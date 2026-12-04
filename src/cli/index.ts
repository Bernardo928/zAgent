// zagent (CLI): Claude Code à esquerda, monitor de agentes à direita, no terminal (via tmux).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { backend } from '../core/backends/registry';
import type { GuardHook, Launch, McpEndpoint } from '../core/backends/types';
import { startMcpServer } from '../core/mcp/server';
import { Orchestrator } from '../core/orchestrator/orchestrator';
import { MAIN_PROMPT, mcpConfigJson } from '../core/orchestrator/prompts';
import { repoRoot } from '../core/orchestrator/git';
import { cleanApply, cleanPlan } from '../core/orchestrator/review';
import { liveAgentBranches } from '../core/store/projectStore';
import { secureDir, writeSecret } from '../core/util/secret';
import type { Settings, WorkerAgent, WorkerPermission } from '../core/types';
import { runIntro, runOutro, type MainAgent } from './intro';
import { Monitor } from './monitor';

const HOME = process.env.ZAGENT_HOME || join(homedir(), '.zagent');
const RUN = join(HOME, 'run');

const HELP = `zagent: Claude Code ou OpenCode com um painel para cada agente paralelo, direto no terminal.

Uso:
  zagent [opções] [-- args extras]   abertura + escolha do agente, depois agente à esquerda e monitor à direita (tmux)
  zagent monitor [opções]            só o monitor (use quando não tiver tmux)
  zagent claude [-- args extras]     abre o Claude Code ligado ao monitor que já está rodando
  zagent opencode [-- args extras]   abre o OpenCode ligado ao monitor que já está rodando
  zagent clean [--yes|--force]       lista worktrees e branches zagent/* do projeto; --yes apaga as juntadas,
                                     --force também as não juntadas (nunca as de agente rodando)
  zagent help

Opções:
  --cwd <pasta>         pasta do projeto (padrão: a atual)
  --model <modelo>      modelo dos agentes paralelos (ex.: sonnet, haiku, opus)
  --permission <modo>   safe | standard | full  (padrão: standard)
  --max <n>             máximo de agentes ao mesmo tempo (padrão: 4)
  --no-isolate          não cria git worktree por agente (não recomendado)
  --agent <nome>        claude | opencode: pula a tela de escolha
  --no-intro            pula a animação de abertura
  --no-terminal         não abre o painel de terminal para você
  --layout <tipo>       wide (tudo numa tela) | narrow (abas, para celular). Padrão: pela largura da tela

  --workers <nome>      claude | opencode: CLI dos agentes paralelos (padrão: a mesma do agente principal)

Digitar /exit no agente principal fecha o zAgent inteiro (e para os agentes que estiverem rodando).

No monitor: ↑↓ escolhe · enter abre · s para · m manda mensagem · n novo agente · x fecha · q sai
Configuração padrão em ${join(HOME, 'settings.json')}.`;

interface Parsed {
  cmd: 'run' | 'monitor' | 'claude' | 'opencode' | 'help' | 'clean';
  yes?: boolean;
  force?: boolean;
  settings: Settings;
  agent?: MainAgent;
  savedAgent?: MainAgent;
  noIntro?: boolean;
  workers?: WorkerAgent;
  /** Mostra o painel de terminal do usuário (padrão: sim). */
  terminal: boolean;
  layout?: 'wide' | 'narrow';
  readyFile?: string;
  hint?: boolean;
  extra: string[];
}

function parse(argv: string[]): Parsed {
  let cmd: Parsed['cmd'] = 'run';
  const dd = argv.indexOf('--');
  const extra = dd >= 0 ? argv.slice(dd + 1) : [];
  const args = dd >= 0 ? argv.slice(0, dd) : argv;

  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(readFileSync(join(HOME, 'settings.json'), 'utf8'));
  } catch { /* sem arquivo: usa o padrão */ }
  const settings: Settings = {
    workspace: process.cwd(),
    workerPermission: 'standard',
    workerModel: '',
    maxConcurrent: 4,
    isolate: true,
    ...saved,
  };
  settings.workspace = process.cwd();
  const savedAgent = (saved as { mainAgent?: MainAgent }).mainAgent;
  delete (settings as Partial<Settings> & { mainAgent?: unknown }).mainAgent;
  const out: Parsed = { cmd, settings, extra, savedAgent, terminal: true };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const val = () => {
      const v = args[++i];
      if (v === undefined) die(`Falta o valor de ${a}.`);
      return v;
    };
    switch (a) {
      case 'monitor':
      case 'claude':
      case 'opencode':
      case 'help':
      case 'clean':
        out.cmd = a;
        break;
      case '-h':
      case '--help':
        out.cmd = 'help';
        break;
      case '--cwd':
        settings.workspace = resolve(val());
        break;
      case '--model':
        settings.workerModel = val();
        break;
      case '--permission': {
        const p = val();
        if (!['safe', 'standard', 'full'].includes(p)) die('--permission deve ser safe, standard ou full.');
        settings.workerPermission = p as WorkerPermission;
        break;
      }
      case '--max':
        settings.maxConcurrent = Math.max(1, Math.min(12, Number(val()) || 4));
        break;
      case '--no-isolate':
        settings.isolate = false;
        break;
      case '--agent': {
        const v = val();
        if (v !== 'claude' && v !== 'opencode') die('--agent deve ser claude ou opencode.');
        out.agent = v;
        break;
      }
      case '--no-intro':
        out.noIntro = true;
        break;
      case '--no-terminal':
        out.terminal = false;
        break;
      case '--layout': {
        const v = val();
        if (v !== 'wide' && v !== 'narrow') die('--layout deve ser wide ou narrow.');
        out.layout = v;
        break;
      }
      case '--workers': {
        const v = val();
        if (v !== 'claude' && v !== 'opencode') die('--workers deve ser claude ou opencode.');
        out.workers = v;
        break;
      }
      case '--ready-file':
        out.readyFile = val();
        break;
      case '--yes':
        out.yes = true;
        break;
      case '--force':
        out.force = true;
        break;
      case '--hint':
        out.hint = true;
        break;
      default:
        die(`Opção desconhecida: ${a}\n\n${HELP}`);
    }
  }
  if (!existsSync(settings.workspace)) die(`Pasta não existe: ${settings.workspace}`);
  // Agentes paralelos: --workers, senão a mesma CLI do agente principal (a última escolhida).
  settings.workerAgent = out.workers ?? out.agent ?? savedAgent ?? 'claude';
  return out;
}

function die(msg: string): never {
  process.stderr.write(msg + '\n');
  process.exit(1);
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function settingsFlags(s: Settings): string[] {
  const f = ['--cwd', s.workspace, '--permission', s.workerPermission, '--max', String(s.maxConcurrent)];
  if (s.workerModel) f.push('--model', s.workerModel);
  if (!s.isolate) f.push('--no-isolate');
  f.push('--workers', s.workerAgent ?? 'claude');
  return f;
}

interface SessionInfo {
  pid: number;
  workspace: string;
  mcpConfig: string;
  startedAt: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const AGENT_LABEL: Record<MainAgent, string> = { claude: 'Claude Code', opencode: 'OpenCode' };

/** Servidor MCP do monitor da sessão: URL e cabeçalho com o token principal. */
function sessionMcp(s: SessionInfo): McpEndpoint {
  const { url, headers } = JSON.parse(readFileSync(s.mcpConfig, 'utf8')).mcpServers.zagent;
  return { url, headers };
}

/** Comando do agente principal escolhido, ligado ao monitor da sessão. Grava os arquivos dele (MCP e instruções). */
function mainLaunch(agent: MainAgent, s: SessionInfo, extra: string[], guardHook?: GuardHook): Launch {
  const launch = backend(agent).mainCommand!({
    guardHook,
    cwd: s.workspace,
    mcp: sessionMcp(s),
    systemPrompt: MAIN_PROMPT,
    extra,
    runDir: RUN,
    tag: String(s.pid),
  });
  for (const f of launch.files) writeSecret(f.path, f.content, f.mode);
  return launch;
}

// ------------------------------------------------------------------ zagent monitor
async function runMonitor(p: Parsed): Promise<void> {
  if (!process.stdout.isTTY) die('O monitor precisa de um terminal interativo.');
  secureDir(RUN);
  let monitor: Monitor | null = null;
  const orch = new Orchestrator(() => p.settings, (ev) => monitor?.onEvent(ev), RUN);
  // O detalhe dos erros do servidor MCP vai para um arquivo (o stderr é a tela do monitor).
  const log = (msg: string) => appendFileSync(join(HOME, 'mcp-errors.log'), `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 });
  // `zagent claude` avisa por POST /control/shutdown (com o token principal) quando o agente principal sai.
  const mcp = await startMcpServer(orch, { log, onShutdown: () => shutdown(0) });

  const mcpConfig = join(RUN, `mcp-${process.pid}.json`);
  writeSecret(mcpConfig, mcpConfigJson(mcp.url, mcp.token));
  const info: SessionInfo = { pid: process.pid, workspace: p.settings.workspace, mcpConfig, startedAt: Date.now() };
  const sessionFile = join(RUN, `session-${process.pid}.json`);
  writeSecret(sessionFile, JSON.stringify(info));
  if (p.readyFile) writeSecret(p.readyFile, JSON.stringify(info));

  let exiting = false;
  const shutdown = (code = 0) => {
    if (exiting) return;
    exiting = true;
    orch.shutdown();
    monitor?.close();
    mcp.close();
    // Arquivos da sessão, inclusive os do agente principal (main-<pid>.*).
    const mine = readdirSync(RUN).filter((f) => f.startsWith(`main-${process.pid}.`)).map((f) => join(RUN, f));
    for (const f of [mcpConfig, sessionFile, ...mine]) rmSync(f, { force: true });
    if (process.env.ZAGENT_TMUX_SESSION) {
      spawnSync('tmux', ['kill-session', '-t', process.env.ZAGENT_TMUX_SESSION], { stdio: 'ignore' });
    }
    // Dá tempo para os agentes receberem o sinal de parada.
    setTimeout(() => process.exit(code), 300);
  };
  process.on('SIGHUP', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  monitor = new Monitor(orch, p.settings.workspace, () => shutdown(0), p.hint ? `zagent ${p.agent ?? 'claude'}` : undefined);
  monitor.start();
}

// ------------------------------------------------------------------ zagent claude
function findSession(workspace: string): SessionInfo | null {
  if (!existsSync(RUN)) return null;
  const sessions = readdirSync(RUN)
    .filter((f) => /^session-\d+\.json$/.test(f))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(RUN, f), 'utf8')) as SessionInfo;
      } catch {
        return null;
      }
    })
    .filter((s): s is SessionInfo => !!s && alive(s.pid))
    .sort((a, b) => b.startedAt - a.startedAt);
  return sessions.find((s) => s.workspace === workspace) ?? sessions[0] ?? null;
}

function runMain(p: Parsed, agent: MainAgent): void {
  const s = findSession(p.settings.workspace);
  if (!s) die('Nenhum monitor rodando. Abra outro terminal e rode `zagent monitor` primeiro (ou só `zagent`, com tmux).');
  if (s.workspace !== p.settings.workspace) {
    process.stderr.write(`Aviso: o monitor está na pasta ${s.workspace}. Os agentes vão trabalhar lá.\n`);
  }
  const mcp = sessionMcp(s);
  const cmd = mainLaunch(agent, s, p.extra);
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd.bin);
  const child = spawn(cmd.bin, cmd.args, { stdio: 'inherit', cwd: s.workspace, shell, env: { ...process.env, ...cmd.env, PWD: s.workspace } });
  // /exit no agente principal fecha o zAgent: avisa o monitor (com o token dele, não por PID) para parar os agentes e sair.
  child.on('exit', async (code) => {
    await fetch(mcp.url.replace(/\/mcp$/, '/control/shutdown'), { method: 'POST', headers: mcp.headers, signal: AbortSignal.timeout(3000) })
      .catch(() => { /* monitor já tinha saído */ });
    if (!p.noIntro) await runOutro();
    process.exit(code ?? 0);
  });
}

// ------------------------------------------------------------------ zagent (tmux)
function saveAgentChoice(agent: MainAgent): void {
  const file = join(HOME, 'settings.json');
  let cur: Record<string, unknown> = {};
  try {
    cur = JSON.parse(readFileSync(file, 'utf8'));
  } catch { /* primeiro uso */ }
  mkdirSync(HOME, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...cur, mainAgent: agent }, null, 2));
}

/** Decide o agente principal: --agent, a tela de abertura ou a última escolha. */
async function chooseAgent(p: Parsed): Promise<MainAgent | null> {
  if (p.agent) return p.agent;
  if (!process.stdout.isTTY || !process.stdin.isTTY) return p.savedAgent ?? 'claude';
  const available = { claude: !!backend('claude').resolve(), opencode: !!backend('opencode').resolve() };
  const choice = await runIntro({ skipAnimation: p.noIntro, initial: p.savedAgent, available });
  if (choice) saveAgentChoice(choice);
  return choice;
}

async function runAll(p: Parsed): Promise<void> {
  const agent = await chooseAgent(p);
  if (!agent) return;
  p.agent = agent;
  p.settings.workerAgent = p.workers ?? agent;
  const hasTmux = spawnSync('tmux', ['-V'], { stdio: 'ignore' }).status === 0;
  if (!hasTmux) {
    process.stderr.write(
      'tmux não encontrado, então vou abrir só o monitor aqui.\n' +
        `Abra OUTRO terminal nesta mesma pasta e rode:  zagent ${agent}\n\n` +
        (process.platform === 'win32'
          ? 'Dica: no Windows Terminal, Alt+Shift+D divide a janela.\n'
          : 'Dica: instale o tmux (brew install tmux / apt install tmux) para abrir tudo junto.\n'),
    );
    await new Promise((r) => setTimeout(r, 2500));
    return runMonitor({ ...p, hint: true });
  }

  secureDir(RUN);
  const session = `zagent-${process.pid}`;
  const ready = join(RUN, `ready-${process.pid}.json`);
  rmSync(ready, { force: true });
  const self = [process.execPath, process.argv[1]];
  const cols = process.stdout.columns || 200;
  const rows = process.stdout.rows || 50;
  // -u: força UTF-8 (sem isso, terminais com locale ruim mostram bordas e ícones quebrados).
  const tmux = (...args: string[]) => spawnSync('tmux', ['-u', ...args], { encoding: 'utf8' });

  // Tela estreita (celular): 3 painéis lado a lado não cabem. Vira duas abas:
  // "Trabalho" (agente em cima, terminal embaixo) e "Agentes" (monitor).
  const narrow = p.layout === 'narrow' || (p.layout !== 'wide' && cols < 110);
  const monitorCmd = [...self, 'monitor', ...settingsFlags(p.settings), '--ready-file', ready].map(q).join(' ');
  const r = tmux(
    'new-session', '-d', '-s', session, '-x', String(cols), '-y', String(rows),
    '-c', p.settings.workspace, '-e', `ZAGENT_TMUX_SESSION=${session}`, '-e', `ZAGENT_LAYOUT=${narrow ? 'narrow' : 'wide'}`, monitorCmd,
  );
  if (r.status !== 0) die(`Não consegui abrir o tmux: ${r.stderr}`);

  let info: SessionInfo | null = null;
  for (let i = 0; i < 100 && !info; i++) {
    await new Promise((res) => setTimeout(res, 100));
    try {
      info = JSON.parse(readFileSync(ready, 'utf8'));
    } catch { /* ainda não ficou pronto */ }
  }
  rmSync(ready, { force: true });
  if (!info) {
    tmux('kill-session', '-t', session);
    die('O monitor não iniciou a tempo.');
  }

  // /exit no agente principal fecha a sessão inteira; o monitor recebe SIGHUP e para os agentes.
  const cmd = mainLaunch(agent, info, p.extra);
  const envPrefix = Object.entries(cmd.env).map(([k, v]) => `${k}=${q(v)} `).join('');
  const mainLine = envPrefix + [cmd.bin, ...cmd.args].map(q).join(' ');
  const agentCmd = `${mainLine}; tmux kill-session -t ${q(session)}`;
  // Seu terminal: um shell normal na pasta do projeto. Sair dele (exit) só fecha esse painel.
  const userShell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  const ws = p.settings.workspace;
  const paneId = (r: ReturnType<typeof tmux>) => r.stdout.trim();
  const monitorPane = paneId(tmux('display-message', '-p', '-t', `${session}:0`, '#{pane_id}'));
  const label = (pane: string, text: string) => tmux('set-option', '-p', '-t', pane, '@zlabel', text);

  let agentPane: string;
  let shellPane = '';
  if (narrow) {
    tmux('rename-window', '-t', `${session}:0`, 'Agentes');
    agentPane = paneId(tmux('new-window', '-P', '-F', '#{pane_id}', '-t', session, '-n', 'Trabalho', '-c', ws, agentCmd));
    if (p.terminal) shellPane = paneId(tmux('split-window', '-v', '-P', '-F', '#{pane_id}', '-l', '35%', '-t', agentPane, '-c', ws, userShell));
  } else {
    agentPane = paneId(tmux('split-window', '-h', '-b', '-P', '-F', '#{pane_id}', '-l', '58%', '-t', monitorPane, '-c', ws, agentCmd));
    if (p.terminal) shellPane = paneId(tmux('split-window', '-v', '-P', '-F', '#{pane_id}', '-l', '32%', '-t', agentPane, '-c', ws, userShell));
  }

  // Visual: rótulos fixos nos painéis (o Claude troca o título do terminal, então não usamos o título),
  // mouse para clicar/redimensionar, barra de status com as abas.
  label(monitorPane, 'Agentes');
  label(agentPane, AGENT_LABEL[agent]);
  if (shellPane) label(shellPane, 'Terminal');
  tmux('set-option', '-t', session, 'mouse', 'on');
  tmux('set-option', '-t', session, 'pane-border-status', 'top');
  tmux('set-option', '-t', session, 'pane-border-format', ' #{@zlabel} ');
  tmux('set-option', '-t', session, 'pane-active-border-style', 'fg=colour215');
  tmux('set-option', '-t', session, 'pane-border-style', 'fg=colour238');
  tmux('set-option', '-t', session, 'status-style', 'bg=colour234,fg=colour244');
  // No celular a barra é estreita: só o "z" e as abas, para as abas caberem.
  tmux('set-option', '-t', session, 'status-left', narrow ? '#[fg=colour215,bold] z #[default]' : '#[fg=colour215,bold] zAgent #[default]');
  // Formato das abas é opção de janela: aplica em cada uma.
  for (const w of tmux('list-windows', '-t', session, '-F', '#{window_id}').stdout.split('\n').filter(Boolean)) {
    tmux('set-option', '-w', '-t', w, 'window-status-format', ' #W ');
    tmux('set-option', '-w', '-t', w, 'window-status-current-format', '#[fg=colour255,bg=colour61,bold] #W #[default]');
  }
  tmux(
    'set-option', '-t', session, 'status-right',
    narrow ? '' : ' clique para trocar de painel · q no monitor sai ',
  );
  if (narrow) tmux('select-window', '-t', `${session}:Trabalho`);
  tmux('select-pane', '-t', agentPane);

  if (process.env.TMUX) {
    // Já dentro de um tmux: troca de sessão e volta na hora, então não há tela de saída.
    tmux('switch-client', '-t', session);
  } else {
    spawnSync('tmux', ['-u', 'attach-session', '-t', session], { stdio: 'inherit' });
    // Desanexou (Ctrl+B d)? Então o zAgent continua rodando: só avisa como voltar.
    if (tmux('has-session', '-t', session).status === 0) {
      process.stdout.write(`O zAgent continua rodando em segundo plano. Para voltar: tmux attach -t ${session}\n`);
    } else if (!p.noIntro) {
      await runOutro();
    }
  }
}

// ------------------------------------------------------------------ zagent clean
async function runClean(p: Parsed): Promise<void> {
  const root = await repoRoot(p.settings.workspace);
  if (!root) die('A pasta não é um repositório git: não há worktrees do zAgent para limpar.');
  const plan = await cleanPlan(root, liveAgentBranches(root));
  if (!plan.items.length) return void process.stdout.write('Nada para limpar: nenhuma branch zagent/*.\n');
  const out = process.stdout;
  out.write(`Branch atual do projeto: ${plan.target}\n\n`);
  for (const it of plan.items) {
    const tags = [it.active ? 'AGENTE ATIVO' : it.merged ? 'juntada' : 'NÃO juntada', it.dirty ? 'mudanças não salvas' : ''].filter(Boolean);
    out.write(`  ${it.branch}  (${tags.join(', ')})${it.worktree ? `\n      ${it.worktree}` : ''}\n`);
  }
  if (!p.yes && !p.force) {
    out.write('\nNada foi apagado. Use --yes para apagar as juntadas e limpas, ou --force para incluir as não juntadas.\n');
    return;
  }
  const r = await cleanApply(root, plan, { force: p.force });
  out.write(`\nApagadas: ${r.removed.length ? r.removed.join(', ') : 'nenhuma'}\n`);
  for (const k of r.kept) out.write(`Mantida: ${k.branch} (${k.reason})\n`);
}

// ------------------------------------------------------------------ main
const p = parse(process.argv.slice(2));
if (p.cmd === 'help') {
  process.stdout.write(HELP + '\n');
} else if (p.cmd === 'clean') {
  runClean(p).catch((e) => die(String(e?.message ?? e)));
} else if (p.cmd === 'monitor') {
  runMonitor(p).catch((e) => die(String(e?.stack ?? e)));
} else if (p.cmd === 'claude' || p.cmd === 'opencode') {
  runMain(p, p.cmd);
} else {
  runAll(p).catch((e) => die(String(e?.stack ?? e)));
}
