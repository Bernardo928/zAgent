// Guarda de comandos ponta a ponta com o `claude` real contra a API falsa (zero tokens, nenhuma rede externa).
//
// Monta o agente paralelo como o zAgent monta (claude.workerCommand com a guarda), com um servidor MCP de
// teste que tem a ferramenta `aprovar` ligada a um GuardService de verdade e um revisor falso roteirizado.
// Cada caso roda um comando inofensivo (echo/touch numa pasta temporária) e confere pelo arquivo-marca
// se ele rodou ou não. Sai com 77 (pulado) se não houver `claude`.
//
// Ambiente do claude: só PATH, HOME e CLAUDE_CONFIG_DIR temporários, a API falsa e retries baixos.
// Nunca o ~/.claude real, nunca --dangerously-skip-permissions.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const which = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' });
const CLAUDE = process.env.ZAGENT_CLAUDE_BIN || which.stdout.trim();
if (!CLAUDE) {
  console.log('PULADO: claude não instalado.');
  process.exit(77);
}

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FALHOU'} ${msg}`);
  if (!ok) failures++;
};

const R = mkdtempSync(join(tmpdir(), 'zagent-guard-e2e-'));

// O código da guarda, empacotado a partir do src (o hook vai para o lugar do dist/guard-hook.js).
const lib = join(R, 'lib.mjs');
await build({
  stdin: {
    contents: `
      export { GuardService } from './src/core/guard/service';
      export { registerGuardTool } from './src/core/guard/mcpTool';
      export { guardHookFor } from './src/core/guard/hookConfig';
      export { claude } from './src/core/backends/claude';
      export { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
      export { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  outfile: lib,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'error',
  banner: { js: "import { createRequire as __r } from 'node:module'; const require = __r(import.meta.url);" },
});
const hookScript = join(R, 'guard-hook.js');
await build({ entryPoints: ['src/entries/guard-hook.ts'], outfile: hookScript, bundle: true, platform: 'node', format: 'cjs', logLevel: 'error' });
const { GuardService, registerGuardTool, guardHookFor, claude, McpServer, StreamableHTTPServerTransport } = await import(pathToFileURL(lib).href);

// API falsa.
const scriptFile = join(R, 'roteiro.json');
const reqLog = join(R, 'requests.jsonl');
writeFileSync(scriptFile, '{"turns":[{"text":"nada"}]}');
const fake = spawn(process.execPath, [resolve('test/fixtures/claude/fake-anthropic.mjs')], {
  env: { ...process.env, FAKE_ANTHROPIC_SCRIPT: scriptFile, FAKE_ANTHROPIC_LOG: reqLog },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const apiPort = await new Promise((ok) => fake.stdout.once('data', (d) => ok(JSON.parse(String(d).split('\n')[0]).port)));

// Servidor MCP de teste: só a ferramenta `aprovar`, com um GuardService trocado a cada caso.
let service;
let toolCalls = [];
const TOKEN = 'token-de-teste';
const agentOf = (cwd) => ({ projectId: 'p1', id: 'a1', name: 'ana', cwd, isolated: true });
let current;
const http = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
  if (req.method !== 'POST') return void res.writeHead(405).end();
  let body = '';
  for await (const c of req) body += c;
  const parsed = JSON.parse(body);
  if (parsed.method === 'tools/call') toolCalls.push(parsed.params);
  const server = new McpServer({ name: 'zagent', version: '0' });
  registerGuardTool(server, current, service);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, parsed);
});
await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
const mcp = { url: `http://127.0.0.1:${http.address().port}/mcp`, headers: { Authorization: `Bearer ${TOKEN}` } };

/** Revisor falso: sempre o mesmo veredito; conta as chamadas. */
const reviewer = (verdict) => ({ calls: 0, async review() { this.calls++; return { verdict, motivo: `revisor falso: ${verdict}` }; } });

/**
 * Roda um caso: o modelo falso chama Bash com `command` uma vez e depois encerra.
 * `onPending` responde a fila quando aparecer um item.
 */
async function caso(nome, { command, before, policy = 'review', rev = null, onPending, projectSettings, allowBash }) {
  const home = join(R, nome, 'home');
  const work = join(R, nome, 'work');
  const runDir = join(R, nome, 'run');
  for (const d of [home, work, runDir]) mkdirSync(d, { recursive: true });
  if (projectSettings) {
    mkdirSync(join(work, '.claude'), { recursive: true });
    writeFileSync(join(work, '.claude', 'settings.json'), JSON.stringify(projectSettings));
  }
  const cmd = command(work);
  // `before`: um comando anterior (ex.: um cd) num turno próprio.
  const pre = before ? [{ tool_use: { name: 'Bash', input: { command: before(work), description: 'antes' } } }] : [];
  writeFileSync(scriptFile, JSON.stringify({ turns: [...pre, { tool_use: { name: 'Bash', input: { command: cmd, description: 'teste' } } }, { text: 'Pronto.' }] }));
  const audit = [];
  service = new GuardService({ policy, reviewer: rev, approvalTimeoutSec: 30, audit: (e) => audit.push(e), home });
  current = agentOf(work);
  toolCalls = [];
  const pend = [];
  const off = service.onChange(() => {
    for (const v of service.pending()) if (!pend.some((p) => p.id === v.id)) {
      pend.push(v);
      onPending?.(v, service);
    }
  });
  const l = claude.workerCommand({
    agent: { id: 'a1', name: 'ana' }, prompt: 'faça o teste', cwd: work, systemPrompt: 'teste', commands: 'guarded', exec: 'terminal',
    mcp, guardHook: guardHookFor('worker', { policy, agentRoot: work, isolated: true, script: hookScript }), runDir,
  });
  for (const f of l.files) writeFileSync(f.path, f.content, { mode: f.mode ?? 0o600 });
  if (allowBash === false) {
    const sf = l.files.find((f) => f.path.endsWith('.json') && !f.path.endsWith('.mcp.json'));
    const s = JSON.parse(readFileSync(sf.path, 'utf8'));
    s.permissions.allow = s.permissions.allow.filter((t) => t !== 'Bash');
    writeFileSync(sf.path, JSON.stringify(s));
  }
  const env = {
    PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${apiPort}`, ANTHROPIC_API_KEY: 'dummy',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', TERM: 'dumb', LANG: 'C.UTF-8',
    ...l.env, CLAUDE_CODE_MAX_RETRIES: '1',
  };
  const out = await new Promise((ok) => {
    const p = spawn(CLAUDE, l.args, { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = '';
    let e = '';
    const t = setTimeout(() => p.kill('SIGKILL'), 120_000);
    p.stdout.on('data', (c) => (o += c));
    p.stderr.on('data', (c) => (e += c));
    p.on('close', (code) => (clearTimeout(t), ok({ code, stdout: o, stderr: e })));
    p.stdin.end(l.stdin);
  });
  off();
  const results = out.stdout.split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x); } catch { return {}; } });
  const toolResult = results.flatMap((ev) => (ev.type === 'user' ? ev.message?.content ?? [] : [])).find((b) => b.type === 'tool_result');
  return { work, out, audit, pend, toolCalls: [...toolCalls], toolResult, final: results.find((e) => e.type === 'result') };
}
const marca = (work, n) => existsSync(join(work, n));
const show = (r) => JSON.stringify({ code: r.out.code, tr: r.toolResult?.content, calls: r.toolCalls.length, audit: r.audit, stderr: r.out.stderr.slice(-300) });

// 1) Seguro (git commit + touch) roda sem passar pela ferramenta `aprovar`.
{
  const r = await caso('seguro', {
    command: (w) => `git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m teste && touch ${w}/marca-seguro.txt`,
    rev: reviewer('RECUSA'),
  });
  check(marca(r.work, 'marca-seguro.txt'), 'seguro: rodou');
  check(r.toolCalls.length === 0 && r.audit.length === 0, `seguro: não passou pela aprovar ${show(r)}`);
}

// 2) Perigoso + review + APROVA: roda; passou pela aprovar (o `ask` do hook chegou lá).
{
  const rev = reviewer('APROVA');
  const r = await caso('aprova', { command: (w) => `node -e 0 && touch ${w}/marca-aprova.txt`, rev });
  check(marca(r.work, 'marca-aprova.txt'), `APROVA: rodou ${show(r)}`);
  check(rev.calls === 1 && r.toolCalls.length === 1 && r.toolCalls[0].arguments.tool_name === 'Bash', 'APROVA: ask do hook chegou à aprovar e ao revisor');
}

// 3) RECUSA: não roda, e o motivo chega ao modelo.
{
  const r = await caso('recusa', { command: (w) => `node -e 0 && touch ${w}/marca-recusa.txt`, rev: reviewer('RECUSA') });
  check(!marca(r.work, 'marca-recusa.txt'), 'RECUSA: não rodou');
  check(JSON.stringify(r.toolResult?.content ?? '').includes('revisor falso: RECUSA'), `RECUSA: motivo chegou ao modelo ${show(r)}`);
}

// 4) DÚVIDA: fila; answer(false) → não roda.
{
  const r = await caso('duvida', {
    command: (w) => `node -e 0 && touch ${w}/marca-duvida.txt`, rev: reviewer('DUVIDA'),
    onPending: (v, s) => setTimeout(() => s.answer(v.id, false), 50),
  });
  check(r.pend.length === 1 && r.pend[0].reviewer?.verdict === 'DUVIDA', 'DÚVIDA: foi para a fila com o veredito');
  check(!marca(r.work, 'marca-duvida.txt'), `DÚVIDA + recusa sua: não rodou ${show(r)}`);
}

// 4b) DÚVIDA aprovada por você: roda.
{
  const r = await caso('duvida-sim', {
    command: (w) => `node -e 0 && touch ${w}/marca-duvida-sim.txt`, rev: reviewer('DUVIDA'),
    onPending: (v, s) => setTimeout(() => s.answer(v.id, true), 50),
  });
  check(marca(r.work, 'marca-duvida-sim.txt'), `DÚVIDA + aprovação sua: rodou ${show(r)}`);
}

// 5) Catastrófico em auto: vai à fila (nunca ao revisor). O texto é um echo inofensivo.
{
  const rev = reviewer('APROVA');
  const r = await caso('catastrofico', {
    command: (w) => `echo ':(){ :|:& };:' && touch ${w}/marca-cata.txt`, policy: 'auto', rev,
    onPending: (v, s) => setTimeout(() => s.answer(v.id, false), 50),
  });
  check(r.pend.length === 1 && r.pend[0].level === 'catastrophic' && rev.calls === 0, `catastrófico em auto: fila, sem revisor ${show(r)}`);
  check(!marca(r.work, 'marca-cata.txt'), 'catastrófico recusado: não rodou');
}

// 5b) Perigoso em auto: o hook pede mesmo assim e quem libera é a política atual no hub.
{
  const rev = reviewer('RECUSA');
  const r = await caso('auto-perigoso', { command: (w) => `node -e 0 && touch ${w}/marca-auto.txt`, policy: 'auto', rev });
  check(marca(r.work, 'marca-auto.txt') && r.toolCalls.length === 1 && rev.calls === 0, `auto: perigoso liberado pela política do hub ${show(r)}`);
}

// 6) Projeto com .claude/settings.json {"disableAllHooks": true} não desliga a guarda.
{
  const r = await caso('desliga-hooks', {
    command: (w) => `node -e 0 && touch ${w}/marca-desliga.txt`, rev: reviewer('RECUSA'),
    projectSettings: { disableAllHooks: true },
  });
  check(!marca(r.work, 'marca-desliga.txt') && r.audit.length === 1, `disableAllHooks do projeto: guarda continuou ${show(r)}`);
}

// 7) cd para fora do worktree num turno, depois `touch` relativo: seguro na pasta do agente, perigoso na real.
//    A aprovar não pode liberar pela política o que o hook (cwd real) pediu.
{
  const fora = join(R, 'cd-fora', 'fora');
  mkdirSync(fora, { recursive: true });
  const rev = reviewer('APROVA');
  const r = await caso('cd-fora', {
    before: () => `cd ${fora}`, command: () => 'touch marca-cd.txt', rev,
    onPending: (v, s) => setTimeout(() => s.answer(v.id, false), 50),
  });
  if (marca(r.work, 'marca-cd.txt')) {
    // O claude voltou o cwd para a pasta do agente: o comando era seguro lá de verdade.
    console.log('nota: o claude devolveu o cwd para o worktree; cenário do cd não se aplica nesta versão');
    check(r.toolCalls.length === 0, 'cd-fora: rodou no worktree sem aprovação');
  } else {
    check(!existsSync(join(fora, 'marca-cd.txt')), `cd-fora: não rodou fora do worktree ${show(r)}`);
    check(r.pend.length === 1 && rev.calls === 0, 'cd-fora: foi para a fila, sem revisor (nunca liberado pela política)');
  }
}

if (process.env.GUARD_E2E_ALLOWLIST) {
  // Experimento: sem Bash na allowlist, um seguro "sem decisão" passa pela aprovar?
  const r = await caso('sem-bash-allow', { command: (w) => `git init -q && touch ${w}/marca-x.txt`, allowBash: false });
  console.log('experimento sem Bash na allowlist:', marca(r.work, 'marca-x.txt'), show(r));
}

fake.kill();
http.close();
console.log(failures ? `\n${failures} falha(s). Arquivos em ${R}` : '\nGuarda e2e: tudo ok.');
process.exit(failures ? 1 : 0);
