// Workers órfãos depois de o hub cair: o histórico grava pid + impressão digital; ao reabrir, mata o grupo
// só se ainda for o mesmo processo.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend } from '../../src/core/backends/types';
import { Orchestrator } from '../../src/core/orchestrator/orchestrator';
import { ProjectStore } from '../../src/core/store/projectStore';
import type { Settings } from '../../src/core/types';
import { fingerprint } from '../../src/core/util/orphan';

const posix = process.platform !== 'win32';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('ao reabrir, o grupo órfão do mesmo processo é morto; impressão diferente não', { skip: !posix }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'zagent-orf-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: root });
  const settings: Settings = { workspace: root, workerPermission: 'safe', workerModel: '', maxConcurrent: 4, isolate: true };
  const sleeper: AgentBackend = { ...claude, workerCommand: () => ({ bin: process.execPath, args: ['-e', 'setTimeout(()=>{},60000)'], env: {}, files: [] }) };
  const store = new ProjectStore(root, 'hub-morto');
  const o = new Orchestrator(() => settings, () => {}, join(mkdtempSync(join(tmpdir(), 'r-')), 'run'), { store, backend: () => sleeper });
  const a = await o.spawn({ name: 'x', task: 't', origin: 'user' });
  for (let i = 0; i < 100 && o.get(a.id)!.snap.status !== 'running'; i++) await sleep(20);
  o.post('principal', 'todos', 'força uma gravação');
  store.flush();
  const file = join(root, '.zagent', 'state', 'agents', `${a.id}.json`);
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  const pid = rec.proc.pid as number;
  assert.ok(alive(pid));
  assert.equal(rec.proc.fp, fingerprint(pid));
  // "Hub morto": sem fechar nada; a trava fica com um pid que não existe mais.
  writeFileSync(join(root, '.zagent', 'state', 'lock'), JSON.stringify({ hubId: 'hub-morto', pid: 999999 }));

  // Outro processo vivo com o pid gravado mas impressão diferente: não é tocado.
  const other = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { detached: true, stdio: 'ignore' });
  const fake = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(join(root, '.zagent', 'state', 'agents', 'outro.json'), JSON.stringify({ ...fake, snap: { ...fake.snap, id: 'outro' }, proc: { pid: other.pid, fp: 'linux:diferente' } }));

  const reopened = new ProjectStore(root, 'hub-novo');
  const recs = reopened.loadAgents();
  assert.deepEqual(recs.map((r) => r.snap.status), ['interrupted', 'interrupted']);
  assert.ok(recs.every((r) => !('proc' in r)));
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(30);
  assert.equal(alive(pid), false, 'órfão morto');
  assert.equal(alive(other.pid!), true, 'processo diferente intacto');
  other.kill('SIGKILL');
  reopened.close();
});
