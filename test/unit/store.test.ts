// Histórico do projeto: gravação atômica, queda no meio, compactação, trava e retomada no orquestrador.
import assert from 'node:assert/strict';
import { execSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend } from '../../src/core/backends/types';
import { Orchestrator } from '../../src/core/orchestrator/orchestrator';
import { writeAtomic } from '../../src/core/store/atomic';
import { compactJsonl, readJsonl } from '../../src/core/store/jsonl';
import { acquireLock, releaseLock } from '../../src/core/store/lock';
import { FEED_KEEP, ProjectStore } from '../../src/core/store/projectStore';
import type { AgentSnapshot, FeedItem, Settings } from '../../src/core/types';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';

const posix = process.platform !== 'win32';
const tmp = () => mkdtempSync(join(tmpdir(), 'zagent-store-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const snap = (id: string, status: AgentSnapshot['status']): AgentSnapshot => ({
  id, name: id, task: 't', status, cwd: '/x', isolated: false, backend: 'claude', createdAt: Date.now(),
  costUsd: 0, turns: 0, toolCalls: 0, tokensOut: 0, activity: '', origin: 'user', sessionId: 'sess-' + id,
});
const item = (seq: number): FeedItem => ({ seq, at: 0, kind: 'text', text: `l${seq}` });

test('writeAtomic: troca inteira e não deixa temporário', () => {
  const d = tmp();
  const f = join(d, 'a.json');
  writeAtomic(f, '{"v":1}');
  writeAtomic(f, '{"v":2}');
  assert.equal(readFileSync(f, 'utf8'), '{"v":2}');
  assert.deepEqual(readdirSync(d), ['a.json']);
  if (posix) assert.equal(statSync(f).mode & 0o777, 0o600);
});

test('queda no meio da gravação: arquivo antigo intacto e linha quebrada do jsonl ignorada', () => {
  const d = tmp();
  const f = join(d, 'a.json');
  writeAtomic(f, '{"v":1}');
  // Um processo que cai depois de gravar o temporário e antes do rename.
  const code = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(f + '.99.x.tmp')},'{"v":');process.exit(9)`;
  assert.equal(spawnSync(process.execPath, ['-e', code]).status, 9);
  assert.equal(JSON.parse(readFileSync(f, 'utf8')).v, 1);
  const j = join(d, 'f.jsonl');
  writeFileSync(j, '{"seq":1}\n{"seq":2}\n{"seq":');
  assert.deepEqual(readJsonl(j), [{ seq: 1 }, { seq: 2 }]);
});

test('compactação do jsonl mantém os últimos N', () => {
  const j = join(tmp(), 'f.jsonl');
  appendFileSync(j, Array.from({ length: 50 }, (_, i) => JSON.stringify(item(i))).join('\n') + '\n');
  assert.equal(compactJsonl(j, 10), 10);
  assert.deepEqual(readJsonl<FeedItem>(j).map((x) => x.seq), [40, 41, 42, 43, 44, 45, 46, 47, 48, 49]);
});

test('trava: segundo hub fica só leitura; dono morto perde a trava', { skip: !posix }, () => {
  const d = tmp();
  const lock = join(d, 'lock');
  assert.equal(acquireLock(lock, 'hub-a'), true);
  assert.equal(acquireLock(lock, 'hub-a'), true);
  // Outro hub com o mesmo pid (vivo) mas id diferente: recusa.
  assert.equal(acquireLock(lock, 'hub-b'), false);
  releaseLock(lock, 'hub-b'); // não é dele: não solta
  assert.ok(existsSync(lock));
  // Dono morto: um pid que acabou de sair.
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']).stdout.toString();
  writeFileSync(lock, JSON.stringify({ hubId: 'velho', pid: Number(dead) }));
  assert.equal(acquireLock(lock, 'hub-b'), true);
  releaseLock(lock, 'hub-b');
  assert.ok(!existsSync(lock));
});

test('ProjectStore: grava agrupado, reabre com ativos como interrompidos, só leitura com outro hub', { skip: !posix }, () => {
  const root = tmp();
  const a = new ProjectStore(root, 'hub-1');
  assert.equal(a.readOnly, false);
  assert.equal(statSync(join(root, '.zagent', 'state')).mode & 0o777, 0o700);
  a.saveAgent({ snap: snap('r1', 'running'), baseRef: 'abc' });
  a.saveAgent({ snap: snap('d1', 'done') });
  a.appendFeed('r1', [item(1), item(2)]);
  a.appendBoard({ seq: 1, at: 0, from: 'x', to: 'todos', text: 'oi' });
  // Agrupado: nada gravado antes do flush.
  assert.deepEqual(readdirSync(join(root, '.zagent', 'state', 'agents')), []);
  const b = new ProjectStore(root, 'hub-2');
  assert.equal(b.readOnly, true);
  assert.equal(b.projectId, a.projectId);
  a.close();

  const c = new ProjectStore(root, 'hub-3');
  assert.equal(c.readOnly, false);
  assert.equal(c.projectId, a.projectId);
  const recs = c.loadAgents();
  assert.deepEqual(recs.map((r) => [r.snap.id, r.snap.status]).sort(), [['d1', 'done'], ['r1', 'interrupted']]);
  assert.equal(recs.find((r) => r.snap.id === 'r1')!.baseRef, 'abc');
  assert.deepEqual(c.loadFeed('r1').map((x) => x.seq), [1, 2]);
  assert.equal(c.loadBoard()[0].text, 'oi');
  // Sem tokens no histórico.
  const raw = readFileSync(join(root, '.zagent', 'state', 'agents', 'r1.json'), 'utf8');
  assert.ok(!/"token"|Bearer/i.test(raw));
  c.close();
});

test('ProjectStore compacta o feed para os últimos 2000', () => {
  const root = tmp();
  const s = new ProjectStore(root, 'h');
  for (let i = 0; i < 4; i++) {
    s.appendFeed('a', Array.from({ length: 1000 }, (_, k) => item(i * 1000 + k)));
    s.flush();
  }
  const lines = readFileSync(join(root, '.zagent', 'state', 'feeds', 'a.jsonl'), 'utf8').trim().split('\n').length;
  assert.ok(lines <= FEED_KEEP * 1.5, String(lines));
  const feed = s.loadFeed('a');
  assert.equal(feed.at(-1)!.seq, 3999);
  s.close();
});

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-repo-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: dir });
  return dir;
}

const sleeper: AgentBackend = {
  ...claude,
  workerCommand: () => ({ bin: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'], env: {}, files: [] }),
};

test('orquestrador: grava o histórico, interrompe ao fechar e retoma pela sessão', async () => {
  const ws = repo();
  const settings: Settings = { workspace: ws, workerPermission: 'standard', workerModel: '', maxConcurrent: 4, isolate: true };
  const run = join(tmp(), 'run');
  const store1 = new ProjectStore(ws, 'hub-a');
  const o1 = new Orchestrator(() => settings, () => {}, run, { store: store1, backend: () => ({ ...sleeper, parser: claude.parser }) });
  const a = await o1.spawn({ name: 'api', task: 'faça a api', origin: 'user' });
  for (let i = 0; i < 50 && o1.get(a.id)!.snap.status !== 'running'; i++) await sleep(20);
  o1.post('principal', 'api', 'olá');
  o1.interruptAll();
  for (let i = 0; i < 200 && !o1.get(a.id)!.settled; i++) await sleep(20);
  assert.equal(o1.get(a.id)!.snap.status, 'interrupted');
  store1.close();

  // "Novo hub": lê o histórico, retoma pelo fake-claude.
  const store2 = new ProjectStore(ws, 'hub-b');
  const recs = store2.loadAgents().map((r) => ({ ...r, feed: store2.loadFeed(r.snap.id) }));
  assert.equal(recs[0].snap.status, 'interrupted');
  const o2 = new Orchestrator(() => settings, () => {}, run, { store: store2 });
  o2.restore(recs, store2.loadBoard());
  assert.equal(o2.boardAll().length, 1);
  assert.ok(o2.feed(a.id).some((f) => f.text.includes('olá')));
  // Sem sessão gravada (o sleeper não informa): refaz a tarefa.
  o2.resume(a.id);
  await o2.waitFor([a.id], 20000);
  assert.equal(o2.get(a.id)!.snap.status, 'done');
  o2.archive(a.id);
  store2.flush();
  const saved = JSON.parse(readFileSync(join(ws, '.zagent', 'state', 'agents', `${a.id}.json`), 'utf8'));
  assert.equal(saved.snap.archived, true);
  assert.equal(saved.snap.status, 'done');
  store2.close();
});

test('gate global: só inicia com vaga e devolve ao terminar', async () => {
  const ws = repo();
  const settings: Settings = { workspace: ws, workerPermission: 'standard', workerModel: '', maxConcurrent: 4, isolate: false };
  let free = 1;
  let released = 0;
  const gate = { tryAcquire: () => (free > 0 ? (free--, true) : false), release: () => (free++, released++) };
  const running = new Set<string>();
  let peak = 0;
  const o = new Orchestrator(() => settings, (ev) => {
    if (ev.agent.status === 'running') running.add(ev.agent.id);
    else running.delete(ev.agent.id);
    peak = Math.max(peak, running.size);
  }, join(tmp(), 'run'), { gate });
  const [x, y] = await o.spawnMany([{ name: 'x', task: 't', origin: 'user' }, { name: 'y', task: 't', origin: 'user' }]);
  await o.waitFor([x.id, y.id], 20000);
  assert.equal(o.get(y.id)!.snap.status, 'done');
  assert.equal(peak, 1);
  assert.equal(released, 2);
  assert.equal(free, 1);
});
