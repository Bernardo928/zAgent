// Diff, merge, apagar e limpeza em repositórios temporários.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { commitLeftovers, createWorktree } from '../../src/core/orchestrator/git';
import { agentDiff, cleanApply, cleanPlan, insideZagent, mergeInto, mergePreview, removeWork } from '../../src/core/orchestrator/review';

const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-review-'));
  g(dir, 'init', '-q', '-b', 'main');
  g(dir, 'config', 'user.email', 't@t');
  g(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'a.txt'), 'um\n');
  g(dir, 'add', '-A');
  g(dir, 'commit', '-qm', 'init');
  return dir;
}

/** Worktree de agente com um commit mudando `file`. */
async function agent(root: string, name: string, file = 'b.txt', content = 'novo\n') {
  const ws = await createWorktree(root, name);
  writeFileSync(join(ws.cwd, file), content);
  g(ws.cwd, 'add', '-A');
  g(ws.cwd, 'commit', '-qm', `trabalho de ${name}`);
  return ws as { cwd: string; branch: string; baseRef: string };
}

test('diff base...branch, filtrado e com limite de linhas', async () => {
  const root = repo();
  const ws = await agent(root, 'x', 'b.txt', Array.from({ length: 30 }, (_, i) => `l${i}\x1b[31m`).join('\n') + '\n');
  // Mudança na main depois: não aparece no diff da branch.
  writeFileSync(join(root, 'a.txt'), 'dois\n');
  g(root, 'commit', '-qam', 'main anda');
  const d = await agentDiff(root, ws.baseRef, ws.branch);
  assert.match(d.text, /\+l0/);
  assert.ok(!d.text.includes('\x1b'));
  assert.ok(!d.text.includes('a.txt'));
  assert.equal(d.truncated, false);
  const cut = await agentDiff(root, ws.baseRef, ws.branch, 10);
  assert.equal(cut.truncated, true);
  assert.equal(cut.text.split('\n').length, 10);
  await assert.rejects(agentDiff(root, ws.baseRef, '--output=/tmp/x'));
});

test('prévia e merge na branch atual; recusa com mudança não commitada, HEAD solto e merge em andamento', async () => {
  const root = repo();
  const ws = await agent(root, 'x');
  const p = await mergePreview(root, ws.branch);
  assert.equal(p.target, 'main');
  assert.equal(p.commits.length, 1);
  assert.deepEqual(p.files, ['b.txt']);
  assert.equal(p.blocked, undefined);

  writeFileSync(join(root, 'a.txt'), 'sujo\n');
  assert.match((await mergePreview(root, ws.branch)).blocked!, /não commitadas/);
  const r1 = await mergeInto(root, ws.branch, 'm');
  assert.equal(r1.ok, false);
  g(root, 'checkout', '-q', '--', 'a.txt');

  g(root, 'checkout', '-q', '--detach');
  assert.match((await mergeInto(root, ws.branch, 'm') as { reason: string }).reason, /HEAD solto/);
  g(root, 'checkout', '-q', 'main');

  const ok = await mergeInto(root, ws.branch, 'zagent: junta x');
  assert.equal(ok.ok, true);
  assert.ok(existsSync(join(root, 'b.txt')));
  // Nunca push: não há remoto, e nada tentou.
  assert.equal(g(root, 'remote'), '');
});

test('conflito: merge desfeito e arquivos listados', async () => {
  const root = repo();
  const ws = await agent(root, 'x', 'a.txt', 'do agente\n');
  writeFileSync(join(root, 'a.txt'), 'da main\n');
  g(root, 'commit', '-qam', 'main');
  const r = await mergeInto(root, ws.branch, 'm');
  assert.equal(r.ok, false);
  assert.deepEqual((r as { conflicts: string[] }).conflicts, ['a.txt']);
  assert.equal(g(root, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.match((await mergePreview(root, ws.branch)).blocked ?? 'livre', /livre/);
});

test('apagar: não juntada exige force; apaga worktree e branch', async () => {
  const root = repo();
  const ws = await agent(root, 'x');
  await assert.rejects(removeWork(root, ws.branch), /não foi juntada/);
  await removeWork(root, ws.branch, { force: true });
  assert.ok(!existsSync(ws.cwd));
  assert.equal(g(root, 'branch', '--list', ws.branch), '');
  await assert.rejects(removeWork(root, 'main', { force: true }), /Só apago/);
});

test('insideZagent confere o caminho real (link para fora é recusado)', () => {
  const root = repo();
  mkdirSync(join(root, '.zagent', 'worktrees'), { recursive: true });
  const fora = mkdtempSync(join(tmpdir(), 'fora-'));
  symlinkSync(fora, join(root, '.zagent', 'worktrees', 'link'));
  assert.equal(insideZagent(root, join(root, '.zagent', 'worktrees', 'link')), false);
  mkdirSync(join(root, '.zagent', 'worktrees', 'ok'));
  assert.equal(insideZagent(root, join(root, '.zagent', 'worktrees', 'ok')), true);
  assert.equal(insideZagent(root, root), false);
});

test('limpeza: plano mostra juntada/não juntada/suja/ativa; --yes só juntadas; --force inclui as outras, nunca ativa', async () => {
  const root = repo();
  const merged = await agent(root, 'juntada', 'm.txt');
  g(root, 'merge', '-q', '--no-ff', '--no-edit', merged.branch);
  const loose = await agent(root, 'solta', 's.txt');
  const dirty = await agent(root, 'suja', 'd.txt');
  g(root, 'merge', '-q', '--no-ff', '--no-edit', dirty.branch);
  writeFileSync(join(dirty.cwd, 'nao-salvo.txt'), 'x');
  const busy = await agent(root, 'ativa', 'z.txt');
  const owners = new Map([[busy.branch, { agentId: 'a1', active: true }]]);

  const plan = await cleanPlan(root, owners);
  const by = (b: string) => plan.items.find((i) => i.branch === b)!;
  assert.equal(plan.items.length, 4);
  assert.equal(by(merged.branch).merged, true);
  assert.equal(by(loose.branch).merged, false);
  assert.equal(by(dirty.branch).dirty, true);
  assert.equal(by(busy.branch).active, true);

  const r1 = await cleanApply(root, plan);
  assert.deepEqual(r1.removed, [merged.branch]);
  assert.equal(r1.kept.length, 3);

  const r2 = await cleanApply(root, await cleanPlan(root, owners), { force: true });
  assert.deepEqual(r2.removed.sort(), [dirty.branch, loose.branch].sort());
  assert.deepEqual(r2.kept.map((k) => k.branch), [busy.branch]);
  assert.ok(existsSync(busy.cwd));
});

test('merge e commit automático não rodam hooks do repositório', { skip: process.platform === 'win32' }, async () => {
  const root = repo();
  const marker = join(root, '..', `hook-rodou-${Date.now()}`);
  const hooks = join(root, '.git', 'hooks');
  for (const h of ['pre-merge-commit', 'post-merge', 'pre-commit', 'commit-msg', 'post-commit']) {
    writeFileSync(join(hooks, h), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
  }
  // E um core.hooksPath escrito pelo agente.
  g(root, 'config', 'core.hooksPath', hooks);
  const ws = await agent(root, 'x');
  assert.equal(existsSync(marker), true, 'sem a proteção o hook roda (commit do próprio teste)');
  rmSync(marker);
  writeFileSync(join(ws.cwd, 'resto.txt'), 'x');
  assert.equal(await commitLeftovers(ws.cwd, 'x'), true);
  assert.equal((await mergeInto(root, ws.branch, 'm')).ok, true);
  assert.equal(existsSync(marker), false);
});
