// Guarda ligada ao hub: falha fechada no orquestrador e o hook/ferramenta montados pelo hub.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude, DENY_RULES } from '../../src/core/backends/claude';
import type { AgentBackend, WorkerCtx } from '../../src/core/backends/types';
import { createHubGuard } from '../../src/core/hub/guard';
import { Hub } from '../../src/core/hub/hub';
import { DEFAULT_SETTINGS } from '../../src/core/settings/schema';
import { Orchestrator } from '../../src/core/orchestrator/orchestrator';
import type { Settings } from '../../src/core/types';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-hg-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: dir });
  return dir;
}

/** Backend que registra o WorkerCtx e roda o fake-claude. */
function spy() {
  const seen: WorkerCtx[] = [];
  const b: AgentBackend = { ...claude, workerCommand: (ctx) => (seen.push(ctx), claude.workerCommand(ctx)) };
  return { seen, b };
}

const settings = (ws: string): Settings => ({ workspace: ws, workerPermission: 'standard', workerModel: '', maxConcurrent: 4, isolate: true });

test('modo guardado sem hook: o worker roda sem comandos e o feed avisa', async () => {
  for (const guardHook of [undefined, () => undefined, () => { throw new Error('sem script'); }]) {
    const { seen, b } = spy();
    const ws = repo();
    const o = new Orchestrator(() => settings(ws), () => {}, join(mkdtempSync(join(tmpdir(), 'r-')), 'run'), { backend: () => b, guardHook });
    const a = await o.spawn({ name: 'x', task: 't', origin: 'user' });
    await o.waitFor([a.id], 20000);
    assert.equal(seen[0].commands, 'none');
    assert.equal(seen[0].guardHook, undefined);
    assert.ok(o.feed(a.id).some((f) => /Guarda de comandos indisponível/.test(f.text)));
  }
});

test('com hook: o worker roda guardado com o hook', async () => {
  const { seen, b } = spy();
  const ws = repo();
  const hook = { command: 'node /x/guard-hook.js', env: { A: '1' } };
  const o = new Orchestrator(() => settings(ws), () => {}, join(mkdtempSync(join(tmpdir(), 'r-')), 'run'), { backend: () => b, guardHook: () => hook });
  const a = await o.spawn({ name: 'x', task: 't', origin: 'user' });
  await o.waitFor([a.id], 20000);
  assert.equal(seen[0].commands, 'guarded');
  assert.deepEqual(seen[0].guardHook, hook);
});

test('hub com a guarda: hook do worker, ferramenta aprovar, fila e auditoria por projeto', async () => {
  const { seen, b } = spy();
  let hub!: Hub;
  const guard = createHubGuard(() => hub, DEFAULT_SETTINGS, { reviewer: null, script: '/x/guard-hook.js' });
  hub = new Hub({ ...guard.options, home: join(mkdtempSync(join(tmpdir(), 'h-')), 'z'), backend: () => b });
  await hub.start();
  const ws = repo();
  const p = await hub.openProject(ws);
  const a = await hub.spawn(p.id, { name: 'x', task: 't' });
  for (let i = 0; i < 200 && (await hub.agents(p.id))[0].status !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen[0].commands, 'guarded');
  assert.match(seen[0].guardHook!.command, /guard-hook\.js/);
  assert.equal(Object.values(seen[0].guardHook!.env).includes('worker'), true);

  // Um comando perigoso vai para a fila (sem revisor) e aparece no HubApi.
  const pend = guard.service.check({ projectId: p.id, agentId: a.id, agentName: 'x', command: 'git push --force origin main', cwd: ws, isolated: true });
  for (let i = 0; i < 50 && !(await hub.approvals()).length; i++) await new Promise((r) => setTimeout(r, 10));
  const [ap] = await hub.approvals();
  assert.equal(ap.projectId, p.id);
  assert.equal((await hub.projects())[0].approvals, 1);
  assert.equal(await hub.answerApproval(ap.id, false), true);
  assert.equal((await pend).allow, false);
  const audit = join(ws, '.zagent', 'state', 'guard.jsonl');
  assert.ok(existsSync(audit));
  assert.equal(JSON.parse(readFileSync(audit, 'utf8').trim().split('\n').pop()!).by, 'usuario');

  // A rota MCP do agente tem a ferramenta aprovar.
  const ep = hub.mainEndpoint(p.id);
  const rt = (hub as unknown as { projectsById: Map<string, { orch: Orchestrator }> }).projectsById.get(p.id)!.orch.get(a.id)!;
  const res = await fetch(ep.url.replace(/\/mcp$/, `/agent/${a.id}`), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', Authorization: `Bearer ${(rt as unknown as { token: string }).token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.match(await res.text(), /"aprovar"/);
  await hub.close();
});

test('--permission full: guardado com política auto; perigoso passa, catastrófico vai para a fila', async () => {
  const { seen, b } = spy();
  let hub!: Hub;
  const guard = createHubGuard(() => hub, DEFAULT_SETTINGS, { reviewer: null, script: '/x/guard-hook.js' });
  hub = new Hub({ ...guard.options, home: join(mkdtempSync(join(tmpdir(), 'h-')), 'z'), backend: () => b, overrides: { permission: 'full' } });
  await hub.start();
  const ws = repo();
  const p = await hub.openProject(ws);
  assert.equal(hub.runtimeSettings(ws).workerPermission, 'standard');
  assert.equal(hub.policy, 'auto');
  const a = await hub.spawn(p.id, { name: 'x', task: 't' });
  for (let i = 0; i < 200 && (await hub.agents(p.id))[0].status !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(seen[0].commands, 'guarded');
  assert.equal(seen[0].guardHook!.env.ZAGENT_GUARD_POLICY, 'auto');
  const base = { projectId: p.id, agentId: a.id, agentName: 'x', cwd: ws, isolated: true };
  assert.equal((await guard.service.check({ ...base, command: 'git push --force origin main' })).allow, true);
  const cat = guard.service.check({ ...base, command: 'rm -rf ~' });
  for (let i = 0; i < 50 && !(await hub.approvals()).length; i++) await new Promise((r) => setTimeout(r, 10));
  const [ap] = await hub.approvals();
  assert.equal(ap.level, 'catastrophic');
  await hub.answerApproval(ap.id, false);
  assert.equal((await cat).allow, false);
  await hub.close();
});

test('desktop (denylistWithoutHook): guardado sem hook mantém o shell com o bloqueio fixo', async () => {
  const { seen, b } = spy();
  const ws = repo();
  const run = join(mkdtempSync(join(tmpdir(), 'r-')), 'run');
  let settingsJson = '';
  const peek: AgentBackend = { ...b, workerCommand: (ctx) => {
    const l = b.workerCommand(ctx);
    settingsJson = l.files.find((f) => f.path.endsWith(`worker-${ctx.agent.id}.json`))?.content ?? '';
    return l;
  } };
  const o = new Orchestrator(() => settings(ws), () => {}, run, { backend: () => peek, denylistWithoutHook: true });
  const a = await o.spawn({ name: 'x', task: 't', origin: 'user' });
  await o.waitFor([a.id], 20000);
  assert.equal(seen[0].commands, 'guarded');
  assert.equal(seen[0].guardHook, undefined);
  assert.deepEqual(JSON.parse(settingsJson).permissions.deny, DENY_RULES);
  assert.ok(JSON.parse(settingsJson).permissions.allow.includes('Bash'));
  assert.ok(!o.feed(a.id).some((f) => /Guarda de comandos indisponível/.test(f.text)));
});

test('fechar o projeto recusa as aprovações pendentes dele e audita no projeto', async () => {
  let hub!: Hub;
  const guard = createHubGuard(() => hub, DEFAULT_SETTINGS, { reviewer: null, script: '/x/guard-hook.js' });
  hub = new Hub({ ...guard.options, home: join(mkdtempSync(join(tmpdir(), 'h-')), 'z') });
  await hub.start();
  const ws = repo();
  const p = await hub.openProject(ws);
  const pend = guard.service.check({ projectId: p.id, agentId: 'a', agentName: 'x', command: 'git push --force origin main', cwd: ws, isolated: true });
  for (let i = 0; i < 50 && !(await hub.approvals()).length; i++) await new Promise((r) => setTimeout(r, 10));
  await hub.closeProject(p.id);
  const d = await pend;
  assert.equal(d.allow, false);
  assert.match(d.message, /projeto foi fechado/);
  assert.equal((await hub.approvals()).length, 0);
  const last = JSON.parse(readFileSync(join(ws, '.zagent', 'state', 'guard.jsonl'), 'utf8').trim().split('\n').pop()!);
  assert.equal(last.decision, 'deny');
  assert.equal(last.by, 'usuario');
  await hub.close();
});
