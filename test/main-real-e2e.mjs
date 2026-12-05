// Agente principal ponta a ponta com o `claude` real contra a API falsa (zero tokens, nenhuma rede externa).
//
// Abre o zAgent (`--agent claude --no-intro`) num tmux próprio e confere:
//   - "No, exit" na tela de confiança do claude NÃO fecha a sessão: o painel mostra o aviso do zAgent;
//   - Enter relança o claude; "Yes, I trust this folder" abre a interface;
//   - a primeira requisição à API traz as ferramentas `mcp__zagent__` (o MCP do zAgent entrou).
// Sai com 77 (pulado) se não houver `claude` ou `tmux`.
//
// Ambiente: HOME, CLAUDE_CONFIG_DIR, ZAGENT_HOME e TMUX_TMPDIR temporários (o tmux do zAgent fica num
// servidor só deste teste). Nunca o ~/.claude real.
import { execSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const which = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' });
const CLAUDE = which.stdout.trim();
if (!CLAUDE || spawnSync('tmux', ['-V']).status !== 0) {
  console.log(`PULADO: ${CLAUDE ? 'tmux' : 'claude'} não instalado.`);
  process.exit(77);
}

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok  ' : 'FALHOU'} ${msg}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms) {
  for (let t = 0; t < ms && !cond(); t += 200) await sleep(200);
  return cond();
}

const R = mkdtempSync(join(tmpdir(), 'zagent-main-e2e-'));
const home = join(R, 'home');
mkdirSync(join(home, '.claude'), { recursive: true });
// Sem isso o claude mostra o onboarding (tema) antes da tela de confiança e pergunta sobre a chave da API.
writeFileSync(
  join(home, '.claude', '.claude.json'),
  JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', lastOnboardingVersion: '2.1.337', customApiKeyResponses: { approved: ['dummy'], rejected: [] } }),
);
const zhome = join(R, 'zagent');
const tmuxDir = join(R, 'tmux');
mkdirSync(tmuxDir, { mode: 0o700 });
const ws = join(R, 'projeto');
mkdirSync(ws);
execSync('git init -q -b main && git config user.email t@t && git config user.name t && echo x > a && git add -A && git commit -qm init', { cwd: ws });

// API falsa: uma resposta de texto basta.
const scriptFile = join(R, 'roteiro.json');
const reqLog = join(R, 'requests.jsonl');
const portFile = join(R, 'porta');
writeFileSync(scriptFile, JSON.stringify({ turns: [{ text: 'Oi do modelo falso.' }], aux: { text: 'ok' } }));
const fake = spawn(process.execPath, [resolve('test/fixtures/claude/fake-anthropic.mjs')], {
  env: { ...process.env, FAKE_ANTHROPIC_SCRIPT: scriptFile, FAKE_ANTHROPIC_LOG: reqLog, FAKE_ANTHROPIC_PORT_FILE: portFile },
  stdio: 'ignore',
});
await until(() => existsSync(portFile) && readFileSync(portFile, 'utf8').trim() !== '', 5000);
const port = readFileSync(portFile, 'utf8').trim();

const S = 'zagent-main-e2e-' + process.pid;
const L = ['-L', S];
const env = {
  PATH: process.env.PATH,
  HOME: home,
  CLAUDE_CONFIG_DIR: join(home, '.claude'),
  ZAGENT_HOME: zhome,
  TMUX_TMPDIR: tmuxDir,
  TERM: 'xterm-256color',
  LANG: process.env.LANG || 'C.UTF-8',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
  ANTHROPIC_API_KEY: 'dummy',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_MAX_RETRIES: '1',
};
const cmd = `cd ${ws} && exec env -i ${Object.entries(env).map(([k, v]) => `${k}='${v}'`).join(' ')} ${process.execPath} ${resolve('dist/cli.js')} --agent claude --no-intro`;
const tm = (...a) => spawnSync('tmux', [...L, ...a], { encoding: 'utf8', env: { ...process.env, TMUX: '' } });
const alive = () => tm('has-session', '-t', S).status === 0;
const screen = () => tm('capture-pane', '-p', '-t', S).stdout ?? '';
const keys = (...k) => tm('send-keys', '-t', S, ...k);
const trustRe = /Quick safety check|trust (the files in )?this folder/i;

try {
  tm('-u', 'new-session', '-d', '-s', S, '-x', '200', '-y', '50', cmd);

  // a) + b) tela de confiança; Enter escolhe o padrão ("No, exit").
  check(await until(() => trustRe.test(screen()), 30000), 'tela de confiança do claude aparece');
  await sleep(500);
  keys('Enter');

  // c) a sessão continua e mostra o aviso do zAgent.
  check(await until(() => /fechou \(código \d+\)/.test(screen()), 15000), 'aviso do zAgent aparece depois do "No, exit"');
  const t = screen();
  check(/Enter abre de novo/.test(t) && /Yes, I trust this folder/.test(t), 'aviso traz a dica e as teclas');
  await sleep(1500);
  check(alive(), 'sessão continua viva');

  // d) Enter relança o claude, que volta à tela de confiança.
  keys('Enter');
  check(await until(() => trustRe.test(screen()) && !/Enter abre de novo/.test(screen().split('\n').slice(-3).join('\n')), 30000), 'Enter relança o claude (tela de confiança de novo)');
  await sleep(500);

  // e) seta para baixo + Enter: "Yes, I trust this folder".
  keys('Down');
  await sleep(300);
  keys('Enter');
  check(await until(() => /shift\+tab to cycle|for shortcuts/.test(screen()), 30000), 'interface do claude carrega');
  await sleep(3000);

  // f) mensagem curta; a requisição traz as ferramentas do zAgent.
  keys('-l', 'oi');
  await sleep(300);
  keys('Enter');
  // As ferramentas do MCP chegam em `tools` ou, quando adiadas (ToolSearch), na lista de ferramentas
  // disponíveis dentro das mensagens: um nome por linha. As regras de permissão (--allowedTools) não contam.
  const hasZagentTools = () => {
    if (!existsSync(reqLog)) return false;
    return readFileSync(reqLog, 'utf8').split('\n').filter(Boolean).some((l) => {
      const { body = {} } = JSON.parse(l);
      if ((body.tools ?? []).some((x) => String(x.name).startsWith('mcp__zagent__'))) return true;
      const text = (body.messages ?? []).flatMap((m) => (typeof m.content === 'string' ? [m.content] : (m.content ?? []).map((c) => c.text ?? ''))).join('\n');
      return /^mcp__zagent__spawn_agents$/m.test(text);
    });
  };
  check(await until(hasZagentTools, 30000), 'requisição traz ferramentas mcp__zagent__');
  check(await until(() => /Oi do modelo falso/.test(screen()), 15000), 'resposta da API falsa aparece no claude');
  if (failures) console.log(tm('capture-pane', '-p', '-S', '-200', '-t', S).stdout);
} catch (e) {
  console.error(e);
  failures++;
} finally {
  // g) mata só o que este teste abriu.
  tm('kill-server');
  spawnSync('tmux', ['kill-server'], { env: { ...process.env, TMUX: '', TMUX_TMPDIR: tmuxDir } });
  fake.kill();
}
console.log(failures ? `\n${failures} verificação(ões) falharam` : '\nTudo certo.');
process.exit(failures ? 1 : 0);
