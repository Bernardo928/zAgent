// Lacunas do HubApi apontadas pela TUI: motivo da recusa, limpeza só dos marcados, contadores da limpeza,
// +/- por arquivo e mudanças sem commit, agentsInfo, revisor analisando, exitCode e baseRef no card.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend } from '../../src/core/backends/types';
import { GuardService } from '../../src/core/guard/service';
import { startLocalHub } from '../../src/core/hub/localApi';
import { createWorktree } from '../../src/core/orchestrator/git';
import { agentDiff, cleanApply, cleanPlan, mergePreview } from '../../src/core/orchestrator/review';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-gaps-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && printf "a\\nb\\n" > a.txt && git add -A && git commit -qm init', { cwd: dir });
  return dir;
}

async function agent(root: string, name: string) {
  const ws = (await createWorktree(root, name)) as { cwd: string; branch: string; baseRef: string };
  writeFileSync(join(ws.cwd, 'a.txt'), 'a\nB\nc\n');
  writeFileSync(join(ws.cwd, 'n.txt'), 'novo\n');
  g(ws.cwd, 'add', '-A');
  g(ws.cwd, 'commit', '-qm', 'trabalho');
  writeFileSync(join(ws.cwd, 'sujo.txt'), 'x');
  return ws;
}

test('diff e prévia: +/- por arquivo e mudanças sem commit do worktree', async () => {
  const root = repo();
  const ws = await agent(root, 'x');
  const d = await agentDiff(root, ws.baseRef, ws.branch, undefined, ws.cwd);
  assert.deepEqual(d.files, [{ path: 'a.txt', add: 2, del: 1 }, { path: 'n.txt', add: 1, del: 0 }]);
  assert.deepEqual(d.uncommitted, ['?? sujo.txt']);
  const p = await mergePreview(root, ws.branch, ws.cwd);
  assert.deepEqual(p.fileStats.map((f) => [f.path, f.add, f.del]), [['a.txt', 2, 1], ['n.txt', 1, 0]]);
  assert.deepEqual(p.uncommitted, ['?? sujo.txt']);
});

test('limpeza: commits e arquivos sem commit por item; ids limpa só os marcados', async () => {
  const root = repo();
  const x = await agent(root, 'x');
  const y = await agent(root, 'y');
  const plan = await cleanPlan(root);
  const ix = plan.items.find((i) => i.branch === x.branch)!;
  assert.equal(ix.commits, 1);
  assert.equal(ix.uncommittedFiles, 1);
  const r = await cleanApply(root, plan, { force: true, ids: [y.branch] });
  assert.deepEqual(r.removed, [y.branch]);
  assert.ok(g(root, 'branch', '--list', x.branch));
});

test('guarda: motivo da recusa chega ao agente; revisor analisando aparece e some', async () => {
  let release!: () => void;
  const reviewer = { review: () => new Promise<{ verdict: 'DUVIDA'; motivo: string }>((r) => (release = () => r({ verdict: 'DUVIDA', motivo: '?' }))) };
  const s = new GuardService({ policy: 'review', reviewer });
  const changes: number[] = [];
  s.onChange(() => changes.push(s.reviewing().length));
  const check = s.check({ projectId: 'p', agentId: 'a', agentName: 'a', command: 'git push --force origin main', cwd: '/tmp', isolated: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.reviewing().length, 1);
  assert.equal(s.reviewing()[0].agentName, 'a');
  release();
  for (let i = 0; i < 50 && !s.pending().length; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.reviewing().length, 0);
  assert.ok(changes.includes(1) && changes.includes(0));
  assert.equal(s.answer(s.pending()[0].id, false, 'use um branch novo'), true);
  const d = await check;
  assert.equal(d.allow, false);
  assert.match(d.message, /recusou o comando: use um branch novo/);
});

test('hub: agentsInfo, answerApproval com motivo, exitCode e baseRef no card', async () => {
  const answered: unknown[][] = [];
  const approvals = { pending: () => [], answer: (...a: unknown[]) => (answered.push(a), true), onChange: () => () => {}, reviewing: () => [] };
  const fakeBackend: AgentBackend = { ...claude, resolve: () => ({ path: '/x', version: '9.9' }) };
  const hub = await startLocalHub({ home: join(mkdtempSync(join(tmpdir(), 'h-')), 'z'), approvals, backend: () => fakeBackend });
  const info = await hub.agentsInfo();
  assert.deepEqual(info.claude, { installed: true, version: '9.9', label: 'Claude Code' });
  assert.equal(await hub.answerApproval('id1', false, 'não'), true);
  assert.deepEqual(answered[0], ['id1', false, 'não']);
  assert.deepEqual(await hub.reviewing(), []);
  await hub.close();
});

test('card: exitCode e baseRef curto', async () => {
  const hub = await startLocalHub({ home: join(mkdtempSync(join(tmpdir(), 'h-')), 'z') });
  const root = repo();
  const p = await hub.openProject(root);
  const a = await hub.spawn(p.id, { name: 'x', task: 'tarefa que falha' });
  for (let i = 0; i < 200 && (await hub.agents(p.id))[0].exitCode === undefined; i++) await new Promise((r) => setTimeout(r, 20));
  const [snap] = await hub.agents(p.id);
  assert.equal(snap.id, a.id);
  assert.equal(snap.baseRef, g(root, 'rev-parse', '--short=7', 'HEAD'));
  assert.equal(typeof snap.exitCode, 'number');
  await hub.close();
});
