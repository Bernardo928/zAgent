// Teste da CLI: roda `zagent monitor` num tmux, abre agentes pelo MCP (claude falso) e confere a tela,
// os arquivos com token e o encerramento pelo `zagent claude` (POST /control/shutdown, sem PID).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (spawnSync('tmux', ['-V']).status !== 0) {
  console.log('PULADO: tmux não instalado.');
  process.exit(77);
}

const out = process.env.SHOTS || 'test-results';
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FALHOU'} ${msg}`);
  if (!ok) failures++;
};
const mode = (p) => statSync(p).mode & 0o777;

const ws = mkdtempSync(join(tmpdir(), 'zagent-cli-'));
execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: ws });
const home = mkdtempSync(join(tmpdir(), 'zagent-home-'));
const run = join(home, 'run');
const ready = join(home, 'ready.json');
const S = 'zagent-test-' + process.pid;
const fake = resolve('scripts/fake-claude.mjs');
const cli = resolve('dist/cli.js');
execSync(`tmux -u new-session -d -s ${S} -x 110 -y 46 "ZAGENT_HOME=${home} ZAGENT_CLAUDE_BIN=${fake} node ${cli} monitor --cwd ${ws} --ready-file ${ready}"`);
const alive = () => spawnSync('tmux', ['has-session', '-t', S], { stdio: 'ignore' }).status === 0;
const screen = () => execSync(`tmux capture-pane -p -t ${S}`, { encoding: 'utf8' });
const cap = (name) => {
  writeFileSync(`${out}/${name}.ansi`, execSync(`tmux capture-pane -e -p -t ${S}`, { encoding: 'utf8' }));
  return screen();
};
async function until(cond, ms) {
  for (let t = 0; t < ms && !cond(); t += 100) await sleep(100);
  return cond();
}

let client;
try {
  let info;
  for (let i = 0; i < 50 && !info; i++) {
    await sleep(100);
    try { info = JSON.parse(readFileSync(ready, 'utf8')); } catch {}
  }
  if (!info) throw new Error('o monitor não ficou pronto');
  check(mode(run) === 0o700, 'pasta run em 0700');
  check(readdirSync(run).every((f) => mode(join(run, f)) === 0o600), `arquivos da sessão em 0600: ${readdirSync(run).join(' ')}`);
  check(await until(() => /Nenhum agente (ainda|neste projeto ainda)/.test(screen()), 3000), 'tela inicial vazia');

  const cfg = JSON.parse(readFileSync(info.mcpConfig, 'utf8')).mcpServers.zagent;
  client = new Client({ name: 't', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.headers } }));
  await client.callTool({ name: 'spawn_agents', arguments: { agents: [
    { name: 'api', task: 'Corrigir o 404 de /users/:id e cobrir com testes.' },
    { name: 'front', task: 'Ajustar a tela de perfil (lento).' },
    { name: 'migracao', task: 'Rodar a migração no banco de teste (falha).' },
  ] } });
  check(await until(() => (screen().match(/RODANDO/g) ?? []).length === 3, 10000), 'três cards rodando');
  let t = cap('cli-rodando');
  console.log(t);
  for (const n of ['api', 'front', 'migracao']) check(new RegExp(`${n}\\s+RODANDO`).test(t), `card ${n} rodando`);
  const workers = readdirSync(run).filter((f) => f.startsWith('worker-'));
  check(workers.length === 6, `2 arquivos por agente durante a execução: ${workers.join(' ')}`);
  check(workers.every((f) => mode(join(run, f)) === 0o600), 'arquivos dos agentes em 0600');

  await client.callTool({ name: 'wait_agents', arguments: { timeout_seconds: 60 } });
  await sleep(500);
  t = cap('cli-fim');
  console.log(t);
  check(/api\s+(CONCLUÍDO|PRONTO)/.test(t), 'api pronto');
  check(/front\s+(CONCLUÍDO|PRONTO)/.test(t), 'front pronto');
  check(/migracao\s+(FALHOU|ERRO)/.test(t), 'migracao com erro');
  check(!readdirSync(run).some((f) => f.startsWith('worker-')), 'arquivos dos agentes apagados no fim');

  execSync(`tmux send-keys -t ${S} Enter`);
  check(await until(() => /pasta:? +.*\.zagent\/worktrees\/api-/.test(screen()), 3000), 'enter abre o card com a pasta do worktree');
  // O card compacto mostra só a última linha; o detalhe mostra o feed com o comando negado.
  check(/bloq/i.test(cap('cli-detalhe')), 'comando negado aparece como bloqueado no detalhe');
  await client.close().catch(() => {});

  // `zagent claude` (agente principal = claude falso): quando ele sai, avisa o monitor pelo MCP e tudo fecha.
  execFileSync(process.execPath, [cli, 'claude', '--no-intro', '--cwd', ws], {
    env: { ...process.env, ZAGENT_HOME: home, ZAGENT_CLAUDE_BIN: fake, FAKE_CLAUDE_FAST: '1' },
    input: '',
    stdio: ['pipe', 'ignore', 'inherit'],
    timeout: 30000,
  });
  check(await until(() => !alive(), 5000), 'sair do agente principal fecha o monitor (POST /control/shutdown)');
  const left = readdirSync(run);
  check(left.length === 0, `arquivos da sessão apagados ao sair: ${left.join(' ') || 'nenhum'}`);
} catch (e) {
  console.error(e);
  failures++;
} finally {
  if (alive()) execSync(`tmux kill-session -t ${S}`);
  await client?.close().catch(() => {});
}
console.log(failures ? `\n${failures} verificação(ões) falharam` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
