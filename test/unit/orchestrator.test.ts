// Orquestrador: arquivos dos agentes, corridas e estados. Usa o fake-claude (sem tokens) ou um backend falso.
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend } from '../../src/core/backends/types';
import { Orchestrator, type OrchestratorDeps } from '../../src/core/orchestrator/orchestrator';
import type { AgentEvent, Settings } from '../../src/core/types';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';

const posix = process.platform !== 'win32';
const mode = (p: string) => statSync(p).mode & 0o777;

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-repo-'));
  execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: dir });
  return dir;
}

function setup(over: Partial<Settings> = {}, deps: OrchestratorDeps = {}) {
  const settings: Settings = { workspace: repo(), workerPermission: 'standard', workerModel: '', maxConcurrent: 4, isolate: true, ...over };
  const run = join(mkdtempSync(join(tmpdir(), 'zagent-run-')), 'run');
  const events: AgentEvent[] = [];
  const listeners: Array<(ev: AgentEvent) => void> = [];
  const orch = new Orchestrator(() => settings, (ev) => {
    events.push(ev);
    listeners.forEach((l) => l(ev));
  }, run, deps);
  return { orch, settings, run, events, onEvent: (l: (ev: AgentEvent) => void) => listeners.push(l) };
}

/** Backend que roda um processo parado (até ser morto), com um arquivo de token. */
const sleeper: AgentBackend = {
  ...claude,
  workerCommand: (ctx) => ({
    bin: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 60000)'],
    env: {},
    files: [{ path: join(ctx.runDir, `worker-${ctx.agent.id}.json`), content: '{}' }],
  }),
};

// ---------------------------------------------------------------- arquivos com token

test('arquivos do agente: 0600 durante a execução, pasta 0700, apagados ao terminar', async () => {
  const { orch, run, onEvent } = setup();
  orch.setMcpBase('http://127.0.0.1:9/mcp');
  const seen: string[] = [];
  onEvent((ev) => {
    if (ev.agent.status !== 'running' || seen.length) return;
    for (const f of readdirSync(run)) {
      seen.push(f);
      if (posix) assert.equal(mode(join(run, f)), 0o600, f);
    }
  });
  const a = await orch.spawn({ name: 'api', task: 'corrigir', origin: 'user' });
  const [fim] = await orch.waitFor([a.id], 20000);
  assert.equal(fim.status, 'done');
  assert.deepEqual(seen.sort(), [`worker-${a.id}.json`, `worker-${a.id}.mcp.json`]);
  if (posix) assert.equal(mode(run), 0o700);
  assert.deepEqual(readdirSync(run), []);
});

test('shutdown para os agentes e apaga os arquivos deles', async () => {
  const { orch, run } = setup({}, { backend: () => sleeper });
  const a = await orch.spawn({ name: 'lento', task: 'x', origin: 'user' });
  for (let i = 0; i < 50 && !readdirSync(run).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(readdirSync(run), [`worker-${a.id}.json`]);
  orch.shutdown();
  assert.deepEqual(readdirSync(run), []);
  const [fim] = await orch.waitFor([a.id], 10000);
  assert.equal(fim.status, 'stopped');
  assert.equal(existsSync(join(run, `worker-${a.id}.json`)), false);
});
