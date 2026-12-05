// Orquestrador: arquivos dos agentes, corridas e estados. Usa o fake-claude (sem tokens) ou um backend falso.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claude } from '../../src/core/backends/claude';
import type { AgentBackend, ExecutionTarget } from '../../src/core/backends/types';
import { Orchestrator, type OrchestratorDeps } from '../../src/core/orchestrator/orchestrator';
import type { AgentEvent, Settings } from '../../src/core/types';

process.env.ZAGENT_CLAUDE_BIN = resolve('scripts/fake-claude.mjs');
process.env.FAKE_CLAUDE_FAST = '1';

const posix = process.platform !== 'win32';
const mode = (p: string) => statSync(p).mode & 0o777;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

test('shutdown interrompe os agentes e apaga os arquivos deles', async () => {
  const { orch, run } = setup({}, { backend: () => sleeper });
  const a = await orch.spawn({ name: 'lento', task: 'x', origin: 'user' });
  for (let i = 0; i < 50 && !readdirSync(run).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(readdirSync(run), [`worker-${a.id}.json`]);
  orch.shutdown();
  assert.deepEqual(readdirSync(run), []);
  const [fim] = await orch.waitFor([a.id], 10000);
  assert.equal(fim.status, 'interrupted');
  assert.equal(existsSync(join(run, `worker-${a.id}.json`)), false);
});

// ---------------------------------------------------------------- início e worktree

/** Alvo falso: a preparação só termina quando o teste manda; registra onde cada agente foi lançado. */
function slowTarget() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const launched: Array<{ name: string; cwd: string }> = [];
  const target: ExecutionTarget = {
    kind: 'terminal',
    async prepare(agent) {
      await gate;
      return { cwd: `/nao-existe/${agent.name}`, branch: `zagent/${agent.name}`, baseRef: 'HEAD', isolated: true };
    },
    launch(_launch, ws, agent) {
      launched.push({ name: agent.name, cwd: ws.cwd });
      return spawn(process.execPath, ['-e', ''], { stdio: 'pipe' });
    },
    stop: (proc) => void proc.kill(),
    collect: async () => false,
    dispose() {},
  };
  return { target, launched, open };
}

test('agente preparando o worktree não começa antes dele ficar pronto (corrida do pump)', async () => {
  const { target, launched, open } = slowTarget();
  const { orch } = setup({}, { target });
  const pending = orch.spawn({ name: 'isolado', task: 'x', origin: 'user' });
  await sleep(20);
  assert.equal(orch.list()[0].status, 'preparing');
  // Outro agente (sem isolamento) passa pelo pump enquanto o primeiro prepara.
  const solto = await orch.spawn({ name: 'solto', task: 'x', origin: 'user', isolate: false });
  await orch.waitFor([solto.id], 10000);
  assert.deepEqual(launched.map((l) => l.name), ['solto']);
  open();
  const a = await pending;
  const [fim] = await orch.waitFor([a.id], 10000);
  assert.equal(fim.status, 'done');
  assert.deepEqual(launched[1], { name: 'isolado', cwd: '/nao-existe/isolado' });
});

test('num repositório git sem worktree o agente falha e não roda no seu checkout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-vazio-'));
  execSync('git init -q -b main', { cwd: dir }); // sem nenhum commit: não dá para criar worktree
  const calls: string[] = [];
  const spy: AgentBackend = { ...claude, workerCommand: (ctx) => (calls.push(ctx.cwd), claude.workerCommand(ctx)) };
  const { orch } = setup({ workspace: dir }, { backend: () => spy });
  const a = await orch.spawn({ name: 'api', task: 'x', origin: 'user' });
  const [fim] = await orch.waitFor([a.id], 10000);
  assert.equal(fim.status, 'failed');
  assert.match(fim.error ?? '', /worktree isolado: o repositório ainda não tem nenhum commit/);
  assert.deepEqual(calls, []);
});

test('fora de um repositório git o agente roda na pasta, com aviso', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zagent-solto-'));
  const { orch } = setup({ workspace: dir });
  const a = await orch.spawn({ name: 'api', task: 'x', origin: 'user' });
  const [fim] = await orch.waitFor([a.id], 20000);
  assert.equal(fim.status, 'done');
  assert.equal(fim.isolated, false);
  assert.equal(fim.cwd, dir);
  assert.ok(orch.feed(a.id).some((f) => f.kind === 'stderr' && /não é um repositório git/.test(f.text)));
});

// ---------------------------------------------------------------- lotes e dependências

test('lote: nomes resolvidos antes de criar, dependência guardada por id', async () => {
  const { orch } = setup();
  const velho = await orch.spawn({ name: 'api', task: 'x', origin: 'user' });
  await orch.waitFor([velho.id], 20000);
  const [api2, front] = await orch.spawnMany([
    { name: 'api', task: 'nova api', origin: 'claude' },
    { name: 'front', task: 'tela', origin: 'claude', after: ['api', 'api'] },
  ]);
  assert.equal(api2.name, 'api-2');
  assert.deepEqual(front.after, ['api-2']);
  const [a2, f2] = await orch.waitFor([api2.id, front.id], 30000);
  assert.equal(f2.status, 'done');
  assert.ok(f2.startedAt! >= a2.endedAt!, 'front começou antes da api do mesmo lote terminar');
});

test('nomes reservados, ciclos e dependência inexistente são recusados sem criar nada', async () => {
  const { orch } = setup();
  for (const name of ['todos', 'Principal', 'ALL', 'main']) {
    await assert.rejects(orch.spawn({ name, task: 'x', origin: 'user' }), /reservado/);
  }
  await assert.rejects(
    orch.spawnMany([
      { name: 'a', task: 'x', origin: 'claude', after: ['b'] },
      { name: 'b', task: 'x', origin: 'claude', after: ['a'] },
    ]),
    /circular/,
  );
  await assert.rejects(orch.spawnMany([{ name: 'a', task: 'x', origin: 'claude', after: ['a'] }]), /si mesmo/);
  await assert.rejects(orch.spawnMany([{ name: 'a', task: 'x', origin: 'claude', after: ['fantasma'] }]), /não existe/);
  assert.deepEqual(orch.list(), []);
});

test('etapa anterior falhou: as seguintes ficam "skipped", em cadeia', async () => {
  const { orch } = setup();
  const lote = await orch.spawnMany([
    { name: 'migracao', task: 'falha', origin: 'claude' },
    { name: 'seed', task: 'x', origin: 'claude', after: ['migracao'] },
    { name: 'testes', task: 'x', origin: 'claude', after: ['seed'] },
  ]);
  const res = await orch.waitFor(lote.map((a) => a.id), 20000);
  assert.deepEqual(res.map((r) => r.status), ['failed', 'skipped', 'skipped']);
  assert.match(res[1].error ?? '', /"migracao"/);
  assert.match(res[2].error ?? '', /"seed"/);
});

test('waitFor com id ou nome inexistente dá erro', async () => {
  const { orch } = setup();
  await assert.rejects(orch.waitFor(['nao-existe'], 10), /"nao-existe" não existe/);
});

// ---------------------------------------------------------------- quadro e texto

test('quadro guarda no máximo 1000 mensagens', () => {
  const { orch } = setup();
  for (let i = 0; i < 1005; i++) orch.post('principal', 'todos', `m${i}`);
  const all = orch.boardAll();
  assert.equal(all.length, 1000);
  assert.equal(all[0].text, 'm5');
});

test('texto que vai para o feed sai sem sequências de escape', async () => {
  const { orch } = setup({}, { backend: () => sleeper });
  const a = await orch.spawn({ name: 'lento', task: 'x', origin: 'user' });
  orch.post('principal', 'lento', 'oi \x1b]0;titulo falso\x07\x1b[2Jmundo\u202e');
  const msg = orch.feed(a.id).find((f) => f.kind === 'message');
  assert.equal(msg?.text, '← principal: oi mundo');
  orch.shutdown();
  await orch.waitFor([a.id], 10000);
});

// ---------------------------------------------------------------- processos

/** O processo ainda roda? (zumbi esperando ser recolhido conta como morto) */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return true;
  }
}

test('parar um agente mata o grupo de processos dele (inclusive o que ele abriu)', { skip: !posix }, async () => {
  const pidFile = join(mkdtempSync(join(tmpdir(), 'zagent-pid-')), 'neto');
  const family: AgentBackend = {
    ...claude,
    workerCommand: () => ({
      bin: process.execPath,
      args: [
        '-e',
        `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
         require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
         setInterval(() => {}, 1000);`,
      ],
      env: {},
      files: [],
    }),
  };
  const { orch } = setup({}, { backend: () => family });
  const a = await orch.spawn({ name: 'servidor', task: 'x', origin: 'user' });
  for (let i = 0; i < 250 && !existsSync(pidFile); i++) await sleep(20);
  const neto = Number(readFileSync(pidFile, 'utf8'));
  try {
    orch.stop(a.id);
    const [fim] = await orch.waitFor([a.id], 10000);
    assert.equal(fim.status, 'stopped');
    let vivo = true;
    for (let i = 0; i < 100 && (vivo = alive(neto)); i++) await sleep(20);
    assert.equal(vivo, false, 'o processo aberto pelo agente continuou rodando');
  } finally {
    try {
      process.kill(neto, 'SIGKILL');
    } catch { /* já morreu */ }
  }
});
