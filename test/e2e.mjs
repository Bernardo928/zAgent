// Teste ponta a ponta do app desktop: abre o Electron, simula o Claude principal chamando o MCP e confere
// os cards, as configurações, "abrir pasta", a navegação, as permissões e a confirmação ao fechar.
// Usa o claude falso (scripts/fake-claude.mjs), então não gasta tokens. No Linux precisa de tela (xvfb-run).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const skip = (why) => {
  console.log(`PULADO: ${why}`);
  process.exit(77);
};
let electronBin;
try {
  electronBin = createRequire(import.meta.url)('electron');
} catch {}
if (!electronBin || !existsSync(electronBin)) skip('Electron não instalado (npm install baixa o binário).');
if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) skip('sem tela; rode com xvfb-run.');
const { _electron: electron } = await import('playwright');

const out = process.env.SHOTS || 'test-results';
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FALHOU'} ${msg}`);
  if (!ok) failures++;
};

const ws = mkdtempSync(join(tmpdir(), 'zagent-ws-'));
execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo "# demo" > README.md && git add -A && git commit -qm init', { cwd: ws });
const mcpFile = join(mkdtempSync(join(tmpdir(), 'zagent-mcp-')), 'mcp.json');
const userData = mkdtempSync(join(tmpdir(), 'zagent-ud-'));

const app = await electron.launch({
  args: ['.', `--user-data-dir=${userData}`],
  env: {
    ...process.env,
    ZAGENT_WORKSPACE: ws,
    ZAGENT_CLAUDE_BIN: resolve('scripts/fake-claude.mjs'),
    ZAGENT_MAIN_CMD: process.env.ZAGENT_MAIN_CMD ?? '/bin/bash',
    ZAGENT_DEBUG_MCP_FILE: mcpFile,
  },
});
let client;
try {
  const win = await app.firstWindow();
  await win.setViewportSize?.({ width: 1480, height: 900 });
  await win.waitForSelector('.xterm');
  // O terminal principal (node-pty carregado dentro do Electron) abriu o shell.
  const ptyOk = await win
    .waitForFunction(() => (document.querySelector('.xterm-rows')?.textContent ?? '').trim().length > 0, null, { timeout: 15000 })
    .then(() => true, () => false);
  check(ptyOk, 'terminal principal (node-pty no Electron) mostra o shell');
  for (let i = 0; i < 50 && !existsSync(mcpFile); i++) await sleep(100);
  const { url, token } = JSON.parse(readFileSync(mcpFile, 'utf8'));
  await win.screenshot({ path: `${out}/1-inicio.png` });

  // Diálogos do processo principal: respondidos pelo teste (0 = cancelar, 1 = confirmar).
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = [];
    globalThis.__answer = 0;
    dialog.showMessageBox = async (...args) => {
      globalThis.__asked.push(args.at(-1).message);
      return { response: globalThis.__answer, checkboxChecked: false };
    };
  });
  const answer = (n) => app.evaluate((_e, n) => (globalThis.__answer = n), n);
  const asked = () => app.evaluate(() => globalThis.__asked.splice(0));
  const ipc = (code, arg) => win.evaluate(([code, arg]) => new Function('api', 'arg', `return ${code}`)(window.zagent, arg).then((v) => ({ v }), (e) => ({ e: String(e.message) })), [code, arg]);

  check((await win.evaluate(() => Notification.requestPermission())) === 'denied', 'pedido de permissão (notificação) negado');

  // Configurações: só campos conhecidos; "full" só com a confirmação do processo principal.
  let r = await ipc('api.settings.set(arg)', { workerPermission: 'full' });
  check(r.v?.workerPermission === 'standard', '"full" cancelado no diálogo não liga');
  check((await asked()).length === 1, 'diálogo de confirmação do "full" apareceu');
  await answer(1);
  r = await ipc('api.settings.set(arg)', { workerPermission: 'full' });
  check(r.v?.workerPermission === 'full', '"full" confirmado no diálogo liga');
  r = await ipc('api.settings.set(arg)', { workerPermission: 'standard', workerModel: 'sonnet' });
  check(r.v?.workerPermission === 'standard' && r.v?.workerModel === 'sonnet', 'voltar para "standard" e trocar o modelo');
  check(!!(await ipc('api.settings.set(arg)', { workspace: '/' })).e, 'settings:set recusa trocar a pasta do projeto');
  check(!!(await ipc('api.settings.set(arg)', { workerModel: 'x; rm -rf ~' })).e, 'settings:set recusa modelo com caracteres estranhos');
  check(!!(await ipc('api.settings.set(arg)', { maxConcurrent: 99 })).e, 'settings:set recusa valor fora da faixa');
  await answer(0);

  // Agentes pelo MCP, como o Claude principal faria.
  client = new Client({ name: 'teste', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  check(tools.includes('spawn_agents') && tools.includes('wait_agents'), `ferramentas MCP: ${tools.join(', ')}`);
  await client.callTool({ name: 'spawn_agents', arguments: { agents: [
    { name: 'api', task: 'Corrigir o 404 de /users/:id e cobrir com testes.' },
    { name: 'front', task: 'Ajustar a tela de perfil para mostrar erro amigável (lento).' },
    { name: 'migracao', task: 'Rodar a migração no banco de teste (falha).' },
  ] } });
  await win.waitForSelector('.card >> nth=2');
  await sleep(1500);
  await win.screenshot({ path: `${out}/2-rodando.png` });

  // Fechar com agentes rodando pede confirmação; cancelado, a janela fica.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await sleep(500);
  check((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'fechar com agentes rodando e cancelar mantém a janela');
  check((await asked()).some((m) => /ainda não terminaram/.test(m)), 'confirmação ao fechar com agentes ativos');

  await client.callTool({ name: 'wait_agents', arguments: { timeout_seconds: 60 } });
  await sleep(800);
  await win.screenshot({ path: `${out}/3-concluido.png` });
  const classes = await win.$$eval('.card', (els) => els.map((e) => e.className));
  check(classes.filter((c) => /\bs-done\b/.test(c)).length === 2 && classes.filter((c) => /\bs-failed\b/.test(c)).length === 1, `cards: ${classes.join(' | ')}`);

  // "Abrir pasta": só pelo id de um agente com pasta própria.
  await app.evaluate(({ shell }) => (shell.openPath = async (p) => ((globalThis.__opened = p), '')));
  const list = (await ipc('api.agents.list()')).v;
  const api = list.find((x) => x.agent.name === 'api').agent;
  await ipc('api.agents.openFolder(arg)', api.id);
  check((await app.evaluate(() => globalThis.__opened)) === api.cwd && api.cwd.includes('.zagent/worktrees/api-'), 'abrir pasta pelo id abre o worktree do agente');
  check(!!(await ipc('api.agents.openFolder(arg)', '/etc')).e, 'abrir pasta recusa um caminho no lugar do id');

  check(!execSync('git status --porcelain', { cwd: ws, encoding: 'utf8' }).trim(), 'pasta do projeto sem mudanças');

  // Navegação para fora do app (por último: o Playwright fica esperando a navegação que não acontece).
  const pageUrl = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());
  const before = await pageUrl();
  await win.evaluate(() => (location.href = 'https://example.com/')).catch(() => {});
  await sleep(800);
  check((await pageUrl()) === before && before.startsWith('file://'), 'navegação para fora do app bloqueada');
  const noToken = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check(noToken.status === 401, 'MCP sem token: 401');
} catch (e) {
  console.error(e);
  failures++;
} finally {
  await client?.close().catch(() => {});
  await app.evaluate(() => (globalThis.__answer = 1)).catch(() => {});
  await app.close().catch(() => {});
}
console.log(failures ? `\n${failures} verificação(ões) falharam` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
