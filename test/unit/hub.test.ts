// Hub: vários projetos, limite global, rotas MCP por projeto, socket de controle e histórico.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend } from '../../src/core/backends/types';
import { startControl } from '../../src/core/hub/control';
import { startLocalHub } from '../../src/core/hub/localApi';
import { RemoteHubApi } from '../../src/core/hub/remoteApi';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';
const posix = process.platform !== 'win32';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-hubrepo-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: dir });
  return dir;
}
const home = () => join(mkdtempSync(join(tmpdir(), 'zagent-hubhome-')), 'z');

/** O fake-claude, mas devagar (uns 300 ms), para dar para ver quantos rodam juntos. */
const wrapper = join(mkdtempSync(join(tmpdir(), 'zagent-wrap-')), 'slow.mjs');
writeFileSync(wrapper, `import { spawn } from 'node:child_process';
setTimeout(() => spawn(process.execPath, [${JSON.stringify(resolve('scripts/fake-claude.mjs'))}, ...process.argv.slice(2)], { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 1)), 300);
`);
const slow: AgentBackend = {
  ...claude,
  workerCommand: (ctx) => {
    const l = claude.workerCommand(ctx);
    return { ...l, bin: process.execPath, args: [wrapper, ...l.args] };
  },
};

test('dois projetos, limite global de 1, rodízio e eventos com projectId', async () => {
  const hub = await startLocalHub({ home: home(), overrides: { maxConcurrent: 1 }, backend: () => slow });
  const [a, b] = [repo(), repo()];
  const pa = await hub.openProject(a);
  const pb = await hub.openProject(b);
  assert.notEqual(pa.id, pb.id);
  assert.equal((await hub.openProject(a)).id, pa.id, 'mesma pasta não abre duas vezes');
  const running = new Set<string>();
  let peak = 0;
  const projectsSeen = new Set<string>();
  hub.subscribe((ev) => {
    if (ev.t !== 'agent') return;
    projectsSeen.add(ev.projectId);
    if (ev.agent.status === 'running') running.add(ev.agent.id);
    else running.delete(ev.agent.id);
    peak = Math.max(peak, running.size);
  });
  const x = await hub.spawn(pa.id, { name: 'x', task: 'a' });
  const y = await hub.spawn(pb.id, { name: 'y', task: 'b' });
  const z = await hub.spawn(pa.id, { name: 'z', task: 'c' });
  const done = async (p: string, id: string) => {
    for (let i = 0; i < 300; i++) {
      const s = (await hub.agents(p)).find((q) => q.id === id)!;
      if (s.status === 'done') return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error('não terminou: ' + id);
  };
  await done(pa.id, x.id);
  await done(pb.id, y.id);
  await done(pa.id, z.id);
  assert.equal(peak, 1);
  assert.deepEqual([...projectsSeen].sort(), [pa.id, pb.id].sort());
  // Diff e prévia pelo hub.
  const d = await hub.diff(pa.id, x.id);
  assert.equal(typeof d.text, 'string');
  assert.equal((await hub.mergePreview(pa.id, x.id)).target, 'main');
  await hub.close();
});

test('rota MCP por projeto: token de um projeto não abre o outro', async () => {
  const hub = await startLocalHub({ home: home() });
  const pa = await hub.openProject(repo());
  const pb = await hub.openProject(repo());
  const ea = hub.mainEndpoint(pa.id);
  const eb = hub.mainEndpoint(pb.id);
  assert.match(ea.url, new RegExp(`/p/${pa.id}/mcp$`));
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const h = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const ok = await fetch(ea.url, { method: 'POST', headers: { ...h, ...ea.headers }, body });
  assert.equal(ok.status, 200);
  const cross = await fetch(ea.url, { method: 'POST', headers: { ...h, ...eb.headers }, body });
  assert.equal(cross.status, 401);
  const none = await fetch(ea.url.replace(/\/p\/[^/]+\//, '/p/naoexiste/'), { method: 'POST', headers: { ...h, ...ea.headers }, body });
  assert.equal(none.status, 404);
  await hub.close();
});

test('socket de controle: RemoteHubApi, validação, limite de tamanho, 0600', { skip: !posix }, async () => {
  const hub = await startLocalHub({ home: home() });
  const ctl = await startControl(hub, hub.runDir);
  assert.equal(statSync(ctl.path).mode & 0o777, 0o600);
  assert.equal(statSync(hub.runDir).mode & 0o777, 0o700);
  const api = await RemoteHubApi.connect(ctl.path, ctl.token);
  const events: string[] = [];
  api.subscribe((ev) => events.push(ev.t));
  const p = await api.openProject(repo());
  assert.equal((await api.projects()).length, 1);
  await assert.rejects(api.call('naoexiste' as never), /desconhecido/);
  await assert.rejects(api.call('stop', 1, 2), /inválido/);
  await assert.rejects(api.agents('outro'), /não está aberto/);
  const s = await api.getSettings();
  assert.equal(s.settings.version, 2);
  await assert.rejects(api.call('saveSettings', { version: 1 }), /inválido/);
  // Linha gigante sem \n: conexão derrubada.
  await new Promise<void>((res) => {
    const raw = connect(ctl.path);
    raw.on('close', () => res());
    raw.on('error', () => {});
    raw.resume();
    raw.write('x'.repeat(1024 * 1024 + 10));
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(events.includes('projects'));
  await api.mainExited(p.id);
  assert.equal((await api.projects()).length, 0);
  api.close();
  ctl.close();
  await hub.close();
});

test('fechar o projeto deixa os agentes interrompidos; reabrir mostra e retoma', async () => {
  const h = home();
  const dir = repo();
  const sleeper: AgentBackend = { ...claude, workerCommand: () => ({ bin: process.execPath, args: ['-e', 'setTimeout(()=>{},60000)'], env: {}, files: [] }) };
  const hub1 = await startLocalHub({ home: h, backend: () => sleeper });
  const p1 = await hub1.openProject(dir);
  const a = await hub1.spawn(p1.id, { name: 'api', task: 't' });
  for (let i = 0; i < 100 && (await hub1.agents(p1.id))[0].status !== 'running'; i++) await new Promise((r) => setTimeout(r, 20));
  let empty = false;
  (hub1 as unknown as { opts: { onEmpty: () => void } }).opts.onEmpty = () => (empty = true);
  await hub1.closeProject(p1.id);
  assert.equal(empty, true);
  await hub1.close();

  const hub2 = await startLocalHub({ home: h });
  const p2 = await hub2.openProject(dir);
  assert.equal(p2.id, p1.id);
  const [s] = await hub2.agents(p2.id);
  assert.equal(s.id, a.id);
  assert.equal(s.status, 'interrupted');
  await hub2.resume(p2.id, a.id);
  for (let i = 0; i < 300 && (await hub2.agents(p2.id))[0].status !== 'done'; i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal((await hub2.agents(p2.id))[0].status, 'done');
  await hub2.archive(p2.id, a.id);
  assert.equal((await hub2.agents(p2.id)).length, 0);
  assert.equal((await hub2.agents(p2.id, { archived: true })).length, 1);
  // Segundo hub no mesmo projeto com o primeiro aberto: só leitura.
  const hub3 = await startLocalHub({ home: h });
  const p3 = await hub3.openProject(dir);
  assert.equal(p3.readOnly, true);
  await assert.rejects(hub3.spawn(p3.id, { name: 'n', task: 't' }), /só leitura/);
  await hub3.close();
  await hub2.close();
});

test('socket de controle exige token; o token restrito não aprova comandos nem muda configurações', { skip: !posix }, async () => {
  const hub = await startLocalHub({ home: home(), approvals: { pending: () => [], answer: () => true, onChange: () => () => {} } });
  const ctl = await startControl(hub, hub.runDir);
  await assert.rejects(RemoteHubApi.connect(ctl.path, 'errado'), /não autorizado/);
  // Sem auth: o primeiro pedido derruba a conexão.
  const raw = await new Promise<string>((res) => {
    const s = connect(ctl.path);
    let out = '';
    s.setEncoding('utf8');
    s.on('data', (d) => (out += d));
    s.on('close', () => res(out));
    s.on('error', () => {});
    s.write(JSON.stringify({ id: 1, m: 'answerApproval', a: ['x', true] }) + '\n');
  });
  assert.match(raw, /não autorizado/);
  const main = await RemoteHubApi.connect(ctl.path, ctl.mainToken);
  const p = await main.openProject(repo());
  assert.match((await main.mainEndpoint(p.id)).url, /\/mcp$/);
  assert.equal((await main.hubInfo()).approvalTimeoutSec, 600);
  for (const call of [() => main.answerApproval('x', true), () => main.saveSettings((undefined as never)), () => main.getSettings(), () => main.projects(), () => main.agents(p.id)]) {
    await assert.rejects(call(), /não autorizado/);
  }
  const full = await RemoteHubApi.connect(ctl.path, ctl.token);
  assert.equal(await full.answerApproval('x', true), true);
  main.close();
  full.close();
  ctl.close();
  await hub.close();
});
