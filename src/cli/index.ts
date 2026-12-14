// zagent (CLI): um hub por sessão do tmux com vários projetos em abas; agente principal, shell e monitor por projeto.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { backend } from '../core/backends/registry';
import type { GuardHook } from '../core/backends/types';
import { startControl } from '../core/hub/control';
import { createHubGuard } from '../core/hub/guard';
import { listLeftovers, removeLeftovers, type Leftovers } from '../core/exec/container';
import { Hub, type HubOverrides } from '../core/hub/hub';
import { guardHookFor } from '../core/guard/hookConfig';
import { RemoteHubApi } from '../core/hub/remoteApi';
import { repoRoot } from '../core/orchestrator/git';
import { MAIN_PROMPT, mcpConfigJson } from '../core/orchestrator/prompts';
import { cleanApply, cleanPlan } from '../core/orchestrator/review';
import { loadSettings, saveSettings, zagentHome } from '../core/settings/store';
import { liveAgentBranches } from '../core/store/projectStore';
import { pidAlive } from '../core/store/lock';
import type { WorkerAgent, WorkerPermission } from '../core/types';
import { secureDir, writeSecret } from '../core/util/secret';
import { runIntro, runOutro, type MainAgent } from './intro';
import { runMonitor, runSettings, type RunOptions } from './monitor/index';
import type { HubApi } from '../core/hub/api';
import { q, tmux, tmuxVersion, TmuxUi } from './tmux';
import { detectColorLevel } from './tui/color';

const HOME = zagentHome();
const RUN = join(HOME, 'run');

const HELP = `zagent: Claude Code ou OpenCode com um painel para cada agente paralelo, direto no terminal.

Uso:
  zagent [opções] [-- args extras]   abertura + escolha do agente; abre o projeto numa aba do tmux
  zagent open <pasta>                abre outro projeto numa aba nova (no zAgent que já está rodando)
  zagent monitor [opções]            hub e monitor neste terminal (use quando não tiver tmux)
  zagent claude [-- args extras]     abre o Claude Code ligado ao zAgent que já está rodando
  zagent opencode [-- args extras]   abre o OpenCode ligado ao zAgent que já está rodando
  zagent clean [--yes|--force]       lista worktrees e branches zagent/* do projeto; --yes apaga as juntadas,
                                     --force também as não juntadas (nunca as de agente rodando)
  zagent containers [--yes] [--volumes]
                                     modo Container: lista containers órfãos (o zAgent que abriu caiu) e os
                                     volumes de $HOME; --yes apaga os órfãos, --volumes também os volumes sem uso
  zagent help

Opções (têm prioridade sobre as configurações):
  --cwd <pasta>         pasta do projeto (padrão: a atual)
  --model <modelo>      modelo dos agentes paralelos (ex.: sonnet, haiku, opus)
  --permission <modo>   safe (sem shell) | standard (guarda, política revisão) | full (guarda, política auto:
                        o perigoso passa sozinho, o catastrófico sempre vai para a sua aprovação)
  --max <n>             máximo de agentes ao mesmo tempo, somando todos os projetos (1 a 12)
  --no-isolate          não cria git worktree por agente (não recomendado)
  --agent <nome>        claude | opencode: pula a tela de escolha
  --workers <nome>      claude | opencode: CLI dos agentes paralelos
  --no-intro            pula a animação de abertura
  --no-terminal         não abre o painel de terminal para você
  --layout <tipo>       wide (uma janela por projeto) | narrow (abas, para celular). Padrão: pela largura da tela

/exit no agente principal fecha só a aba daquele projeto; os agentes dele ficam "interrompidos" (r retoma).
Fechar a última aba encerra o zAgent.

No monitor: ↑↓ escolhe · enter abre · s para · r retoma · m mensagem · n novo · x arquiva · [ ] projeto · q fecha
Configuração em ${join(HOME, 'settings.json')}.`;

type Cmd = 'run' | 'monitor' | 'claude' | 'opencode' | 'help' | 'clean' | 'open' | 'hub' | 'main' | 'containers';

interface Parsed {
  cmd: Cmd;
  cwd: string;
  /** Flags que mudam as configurações (vão também para o processo do hub). */
  overrides: HubOverrides;
  flagArgs: string[];
  agent?: MainAgent;
  noIntro?: boolean;
  terminal?: boolean;
  layout?: 'wide' | 'narrow';
  readyFile?: string;
  hint?: boolean;
  yes?: boolean;
  force?: boolean;
  volumes?: boolean;
  project?: string;
  session?: string;
  openPath?: string;
  /** Arquivo de uso único com o token do socket de controle (lido e apagado na hora). */
  tokenFile?: string;
  extra: string[];
}

function die(msg: string): never {
  process.stderr.write(msg + '\n');
  process.exit(1);
}

const isAgent = (v: string): v is MainAgent => v === 'claude' || v === 'opencode';

function parse(argv: string[]): Parsed {
  const dd = argv.indexOf('--');
  const extra = dd >= 0 ? argv.slice(dd + 1) : [];
  const args = dd >= 0 ? argv.slice(0, dd) : argv;
  const out: Parsed = { cmd: 'run', cwd: process.cwd(), overrides: {}, flagArgs: [], extra };
  const o = out.overrides;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const val = () => {
      const v = args[++i];
      if (v === undefined) die(`Falta o valor de ${a}.`);
      return v;
    };
    const keep = (...v: string[]) => out.flagArgs.push(a, ...v);
    switch (a) {
      case 'monitor':
      case 'claude':
      case 'opencode':
      case 'help':
      case 'clean':
      case 'containers':
      case 'hub':
      case 'main':
        out.cmd = a;
        break;
      case 'open':
        out.cmd = 'open';
        if (args[i + 1] && !args[i + 1].startsWith('-')) out.openPath = resolve(args[++i]);
        break;
      case '-h':
      case '--help':
        out.cmd = 'help';
        break;
      case '--cwd':
        out.cwd = resolve(val());
        break;
      case '--model': {
        const v = val();
        if (!/^[A-Za-z0-9._:/@\[\]-]{1,120}$/.test(v)) die('--model inválido.');
        o.model = v;
        keep(v);
        break;
      }
      case '--permission': {
        const p = val();
        if (!['safe', 'standard', 'full'].includes(p)) die('--permission deve ser safe, standard ou full.');
        o.permission = p as WorkerPermission;
        keep(p);
        break;
      }
      case '--max': {
        const v = val();
        o.maxConcurrent = Math.max(1, Math.min(12, Number(v) || 4));
        keep(String(o.maxConcurrent));
        break;
      }
      case '--no-isolate':
        o.isolate = false;
        keep();
        break;
      case '--agent': {
        const v = val();
        if (!isAgent(v)) die('--agent deve ser claude ou opencode.');
        out.agent = v;
        o.mainAgent = v;
        break;
      }
      case '--workers': {
        const v = val();
        if (!isAgent(v)) die('--workers deve ser claude ou opencode.');
        o.workers = v as WorkerAgent;
        keep(v);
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
      case '--ready-file':
        out.readyFile = val();
        break;
      case '--hint':
        out.hint = true;
        break;
      case '--yes':
        out.yes = true;
        break;
      case '--volumes':
        out.volumes = true;
        break;
      case '--force':
        out.force = true;
        break;
      case '--project':
        out.project = val();
        break;
      case '--session':
        out.session = val();
        break;
      case '--token-file':
        out.tokenFile = val();
        break;
      case '--open':
        out.openPath = resolve(val());
        break;
      default:
        die(`Opção desconhecida: ${a}\n\n${HELP}`);
    }
  }
  if (!existsSync(out.cwd)) die(`Pasta não existe: ${out.cwd}`);
  return out;
}

const AGENT_LABEL: Record<MainAgent, string> = { claude: 'Claude Code', opencode: 'OpenCode' };
const self = () => [process.execPath, process.argv[1]];

// ------------------------------------------------------------------ hubs rodando
interface HubInfo {
  hubId: string;
  pid: number;
  sock: string;
  session?: string;
  startedAt: number;
}

const alive = pidAlive;

/** O hub desta sessão do tmux (ZAGENT_HUB_SOCK) ou o mais recente vivo. */
function findHub(): HubInfo | null {
  const env = process.env.ZAGENT_HUB_SOCK;
  if (!existsSync(RUN)) return null;
  const hubs = readdirSync(RUN)
    .filter((f) => /^hub-[0-9a-f]+\.json$/.test(f))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(RUN, f), 'utf8')) as HubInfo;
      } catch {
        return null;
      }
    })
    .filter((h): h is HubInfo => !!h && alive(h.pid) && existsSync(h.sock))
    .sort((a, b) => b.startedAt - a.startedAt);
  return hubs.find((h) => h.sock === env) ?? hubs[0] ?? null;
}

/** Token de escopo restrito do hub (arquivo 0600 em run/; o hub-*.json não leva token). */
const mainTokenFile = (hubId: string) => join(RUN, `hub-${hubId}.main.token`);

async function connectHub(): Promise<RemoteHubApi | null> {
  const h = findHub();
  if (!h) return null;
  let token = '';
  try {
    token = readFileSync(mainTokenFile(h.hubId), 'utf8').trim();
  } catch {
    return null;
  }
  return RemoteHubApi.connect(h.sock, token).catch(() => null);
}

/**
 * Token num arquivo de uso único (0600): o painel recebe só o caminho e apaga o arquivo ao ler.
 * Assim o token nunca vai para o ambiente nem fica parado no disco.
 */
function oneTimeToken(token: string): string {
  const path = join(RUN, `tok-${randomBytes(12).toString('hex')}`);
  writeSecret(path, token);
  return path;
}

/** Lê e apaga o arquivo de token de uso único. */
function takeToken(path: string | undefined): string {
  if (!path) die('uso interno: falta --token-file');
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return die('Token do zAgent já usado ou inexistente.');
  } finally {
    rmSync(path, { force: true });
  }
}

/** Variáveis que os painéis do tmux precisam herdar (o servidor do tmux pode ter outro ambiente). */
function paneEnv(sock: string, session: string): Record<string, string> {
  const env: Record<string, string> = { ZAGENT_HUB_SOCK: sock, ZAGENT_TMUX_SESSION: session };
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && ((/^ZAGENT_/.test(k) && k !== 'ZAGENT_E2E_TOKEN') || /^FAKE_CLAUDE_/.test(k) || k === 'COLORTERM')) env[k] ??= v;
  }
  return env;
}

/** Hub no próprio processo: socket de controle, arquivo de descoberta e encerramento. */
async function hostHub(p: Parsed, hooks: { ui?: TmuxUi; onEmpty: () => void }) {
  secureDir(RUN);
  const log = (msg: string) => {
    try {
      appendFileSync(join(HOME, 'hub.log'), `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 });
    } catch { /* sem log */ }
  };
  let hub: Hub;
  const guard = createHubGuard(() => hub, loadSettings(HOME).settings);
  hub = new Hub({
    ...guard.options,
    home: HOME,
    overrides: p.overrides,
    log,
    onProjectOpened: hooks.ui && ((v) => hooks.ui!.addProject(v)),
    onProjectClosed: hooks.ui && ((id) => hooks.ui!.removeProject(id)),
    onEmpty: hooks.onEmpty,
  });
  await hub.start();
  const ctl = process.platform === 'win32' ? null : await startControl(hub, RUN);
  const infoFile = join(RUN, `hub-${hub.hubId}.json`);
  const info: HubInfo = { hubId: hub.hubId, pid: process.pid, sock: ctl?.path ?? '', session: hooks.ui?.session, startedAt: Date.now() };
  if (ctl) {
    writeSecret(infoFile, JSON.stringify(info));
    writeSecret(mainTokenFile(hub.hubId), ctl.mainToken);
  }
  let closing = false;
  const close = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await hub.close().catch((e) => log(String(e?.stack ?? e)));
    ctl?.close();
    rmSync(infoFile, { force: true });
    rmSync(mainTokenFile(hub.hubId), { force: true });
  };
  return { hub, ctl, info, close, log };
}

// ------------------------------------------------------------------ zagent hub (processo em segundo plano)
async function runHub(p: Parsed): Promise<void> {
  if (!p.session || !p.openPath) die('uso interno: zagent hub --session <nome> --open <pasta>');
  const settings = loadSettings(HOME).settings;
  const agent: MainAgent = p.agent ?? settings.agents.defaultMain;
  let sock = '';
  const ui = new TmuxUi({
    session: p.session,
    narrow: p.layout === 'narrow',
    terminal: p.terminal ?? settings.ui.terminalPane,
    agentLabel: AGENT_LABEL[agent],
    mainCmd: (v) => [...self(), 'main', '--project', v.id, '--agent', agent, '--token-file', oneTimeToken(host!.ctl!.mainToken), '--', ...p.extra].map(q).join(' '),
    monitorCmd: (v) => [...self(), 'monitor', '--project', v.id, '--token-file', oneTimeToken(host!.ctl!.token)].map(q).join(' '),
    env: () => paneEnv(sock, p.session!),
    cols: Number(process.env.ZAGENT_COLS) || 200,
    rows: Number(process.env.ZAGENT_ROWS) || 50,
    theme: settings.ui.theme,
    level: detectColorLevel(),
  });
  let host: Awaited<ReturnType<typeof hostHub>> | undefined;
  const shutdown = async () => {
    await host?.close();
    ui.kill();
    setTimeout(() => process.exit(0), 200);
  };
  host = await hostHub(p, { ui, onEmpty: () => void shutdown() });
  sock = host.info.sock;
  const h = host;
  let timer: NodeJS.Timeout | undefined;
  const refresh = () => {
    if (timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      ui.refresh(await h.hub.projects(), await h.hub.approvals());
    }, 200);
  };
  h.hub.subscribe((ev) => {
    if (ev.t === 'settings') ui.setTheme(ev.settings.ui.theme);
    if (ev.t === 'projects' || ev.t === 'approvals' || ev.t === 'agent' || ev.t === 'settings') refresh();
  });
  process.on('SIGHUP', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  try {
    await h.hub.openProject(p.openPath);
  } catch (e) {
    h.log(String((e as Error)?.stack ?? e));
    await h.close();
    ui.kill();
    process.exit(1);
  }
  refresh();
  // O token de escopo total só sai do processo do hub para os testes ponta a ponta (variável só do hub).
  const e2e = process.env.ZAGENT_E2E_TOKEN === '1' ? { token: h.ctl!.token } : {};
  if (p.readyFile) writeSecret(p.readyFile, JSON.stringify({ ...h.info, ...e2e }));
  // A sessão do tmux sumiu (kill-session, servidor fechado): o hub fecha também.
  setInterval(() => {
    if (!ui.alive()) void shutdown();
  }, 2000);
}

// ------------------------------------------------------------------ zagent main / claude / opencode
/** Roda o agente principal de um projeto; ao sair, avisa o hub (que fecha a aba do projeto). */
async function runMainAgent(
  api: RemoteHubApi,
  projectId: string,
  agent: MainAgent,
  extra: string[],
  guardHook?: GuardHook,
  closeOnExit = true,
): Promise<number> {
  const ep = await api.mainEndpoint(projectId);
  secureDir(RUN);
  const launch = backend(agent).mainCommand!({
    cwd: ep.cwd,
    mcp: { url: ep.url, headers: ep.headers },
    systemPrompt: MAIN_PROMPT,
    extra,
    runDir: RUN,
    tag: `${projectId}-${process.pid}`,
    guardHook,
  });
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(launch.bin);
  let child: ReturnType<typeof spawn> | undefined;
  // Aba fechada (q no monitor, kill-window): apaga os arquivos com token e sai junto.
  const bye = () => {
    for (const f of launch.files) rmSync(f.path, { force: true });
    child?.kill('SIGTERM');
    process.exit(0);
  };
  process.on('SIGHUP', bye);
  process.on('SIGTERM', bye);
  let code: number;
  for (;;) {
    // Os arquivos com token são recriados a cada tentativa (e apagados entre elas).
    for (const f of launch.files) writeSecret(f.path, f.content, f.mode);
    const started = Date.now();
    const c = spawn(launch.bin, launch.args, { stdio: 'inherit', cwd: ep.cwd, shell, env: { ...process.env, ...launch.env, PWD: ep.cwd } });
    child = c;
    code = await new Promise<number>((res) => {
      c.on('exit', (n) => res(n ?? 0));
      c.on('error', (e) => {
        process.stderr.write(`Não consegui abrir o ${AGENT_LABEL[agent]}: ${e.message}\n`);
        res(1);
      });
    });
    child = undefined;
    for (const f of launch.files) rmSync(f.path, { force: true });
    // Saída normal (/exit depois de usar): segue o fluxo de sempre.
    // Saída rápida ou com erro (ex.: "No, exit" na tela de confiança do Claude): não fecha o projeto.
    if ((Date.now() - started >= QUICK_EXIT_MS && code === 0) || !process.stdin.isTTY) break;
    const secs = Math.round((Date.now() - started) / 1000);
    try {
      appendFileSync(join(HOME, 'hub.log'), `${new Date().toISOString()} agente principal (${agent}) do projeto ${projectId} saiu com código ${code} após ${secs}s; aba mantida\n`, { mode: 0o600 });
    } catch { /* sem log */ }
    process.stderr.write(
      `\n\nO ${AGENT_LABEL[agent]} fechou (código ${code}).\n` +
        (agent === 'claude' ? "Se foi na tela 'Do you trust the files in this folder?', escolha 'Yes, I trust this folder' (o padrão 'No, exit' fecha o Claude).\n" : '') +
        'Enter abre de novo · q fecha a aba\n',
    );
    if ((await readRetryKey()) === 'q') break;
  }
  // /exit: fecha só este projeto (os agentes dele ficam interrompidos).
  if (closeOnExit) await Promise.race([api.mainExited(projectId).catch(() => {}), new Promise((r) => setTimeout(r, 8000))]);
  api.close();
  return code;
}

const QUICK_EXIT_MS = 20_000;

/** Espera Enter (relança) ou q (fecha a aba), descartando as teclas que já estavam no buffer. */
function readRetryKey(): Promise<'enter' | 'q'> {
  const stdin = process.stdin;
  return new Promise((res) => {
    let armed = false;
    const onData = (d: Buffer) => {
      if (!armed) return; // tecla que já estava no buffer (ex.: Enter vazado)
      const k = d.toString();
      if (k === 'q' || k === 'Q' || k === '\x03') done('q');
      else if (k === '\r' || k === '\n') done('enter');
    };
    const done = (r: 'enter' | 'q') => {
      clearTimeout(t);
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      res(r);
    };
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdin.resume();
    const t = setTimeout(() => (armed = true), 300);
  });
}

/** Hook da guarda do agente principal (pasta = o projeto, sem isolamento). */
async function mainGuard(api: RemoteHubApi, projectId: string): Promise<GuardHook> {
  const { policy, approvalTimeoutSec } = await api.hubInfo();
  const ep = await api.mainEndpoint(projectId);
  return guardHookFor('main', { policy, agentRoot: ep.cwd, isolated: false, approvalTimeoutSec });
}

async function runMain(p: Parsed): Promise<void> {
  const sock = process.env.ZAGENT_HUB_SOCK;
  if (!sock || !p.project) die('uso interno: zagent main --project <id> (dentro do tmux do zAgent)');
  const api = await RemoteHubApi.connect(sock, takeToken(p.tokenFile));
  process.exit(await runMainAgent(api, p.project, p.agent ?? 'claude', p.extra, await mainGuard(api, p.project)));
}

async function runAttach(p: Parsed, agent: MainAgent): Promise<void> {
  const api = await connectHub();
  if (!api) die('Nenhum zAgent rodando. Abra outro terminal e rode `zagent monitor` primeiro (ou só `zagent`, com tmux).');
  const v = await api.openProject(p.cwd);
  // Hub com tmux: o projeto tem a aba dele, com o próprio agente principal. Este é um a mais, então
  // sair dele não fecha o projeto (nem a sessão inteira, se for a última aba).
  const inTmuxHub = !!findHub()?.session;
  const code = await runMainAgent(api, v.id, agent, p.extra, await mainGuard(api, v.id), !inTmuxHub);
  if (!p.noIntro && process.stdout.isTTY) await runOutro({ theme: loadSettings(HOME).settings.ui.theme });
  process.exit(code);
}

// ------------------------------------------------------------------ zagent monitor
/** Opções do monitor e das configurações (TUI nova, src/cli/monitor). */
function tuiOptions(api: HubApi, p: Parsed, layout: 'wide' | 'narrow'): RunOptions {
  const level = detectColorLevel();
  const names = ['sem cor', '16', '256', 'truecolor'];
  return {
    layout,
    onSwitchProject: (id) => selectProjectWindow(id),
    sessionFlags: {
      maxConcurrent: p.overrides.maxConcurrent !== undefined ? String(p.overrides.maxConcurrent) : undefined,
      policy: p.overrides.permission,
    },
    settingsPath: join(HOME, 'settings.json'),
    colorInfo: `${names[level]} (TERM=${process.env.TERM ?? '?'})`,
  };
}

async function runMonitorCmd(p: Parsed): Promise<void> {
  if (!process.stdout.isTTY) die('O monitor precisa de um terminal interativo.');
  const sock = process.env.ZAGENT_HUB_SOCK;
  if (sock && p.project) {
    // Monitor de uma aba: cliente do hub da sessão.
    const token = takeToken(p.tokenFile);
    const api = await RemoteHubApi.connect(sock, token).catch(() => die('O hub do zAgent não está rodando.'));
    const layout = process.env.ZAGENT_LAYOUT === 'narrow' ? 'narrow' : 'wide';
    const leave = () => {
      api.close();
      process.exit(0);
    };
    process.on('SIGHUP', leave);
    process.on('SIGTERM', leave);
    let projectId: string | undefined = p.project;
    for (;;) {
      let focus = projectId!;
      await runMonitor(api, { ...tuiOptions(api, p, layout), projectId, onQuit: (id) => (focus = id || focus) });
      // q: fecha o projeto em foco (os agentes dele ficam interrompidos). Na aba Agentes, sobrou projeto? Mostra outro.
      await api.closeProject(focus).catch(() => {});
      const rest = await api.projects().catch(() => []);
      if (!rest.length || layout !== 'narrow') return leave();
      projectId = rest[0].id;
    }
  }

  // Sem tmux (ou Windows): hub e monitor no mesmo processo.
  let exiting = false;
  let host: Awaited<ReturnType<typeof hostHub>> | undefined;
  const extraFiles: string[] = [];
  const shutdown = () => {
    if (exiting) return;
    exiting = true;
    void (host?.close() ?? Promise.resolve()).finally(() => {
      for (const f of extraFiles) rmSync(f, { force: true });
      setTimeout(() => process.exit(0), 300);
    });
  };
  host = await hostHub(p, { onEmpty: shutdown });
  const view = await host.hub.openProject(p.cwd);
  // Compatibilidade: arquivo com o MCP do agente principal (o `--ready-file` aponta para ele).
  const ep = host.hub.mainEndpoint(view.id);
  const mcpConfig = join(RUN, `mcp-${process.pid}.json`);
  writeSecret(mcpConfig, mcpConfigJson(ep.url, ep.headers.Authorization.replace(/^Bearer /, '')));
  extraFiles.push(mcpConfig);
  if (p.readyFile) writeSecret(p.readyFile, JSON.stringify({ ...host.info, workspace: view.path, projectId: view.id, mcpConfig }));
  process.on('SIGHUP', shutdown);
  process.on('SIGTERM', shutdown);
  await runMonitor(host.hub, { ...tuiOptions(host.hub, p, 'wide'), projectId: view.id, onSwitchProject: undefined });
  shutdown();
}

// ------------------------------------------------------------------ zagent (tmux) e zagent open
/** Decide o agente principal: --agent, o portal ou o padrão das configurações. */
async function chooseAgent(p: Parsed): Promise<MainAgent | null> {
  const loaded = loadSettings(HOME);
  const saved = loaded.settings.agents.defaultMain;
  if (p.agent) return p.agent;
  if (!process.stdout.isTTY || !process.stdin.isTTY) return saved;
  const available = { claude: !!backend('claude').resolve(), opencode: !!backend('opencode').resolve() };
  // Antes do hub existir, as configurações do portal usam um hub sem projetos (só lê e grava o arquivo).
  const local = new Hub({ home: HOME });
  const choice = await runIntro({
    skipAnimation: p.noIntro || !loaded.settings.ui.intro,
    initial: saved,
    available,
    enabled: loaded.settings.agents.enabled,
    theme: loaded.settings.ui.theme,
    onTheme: async (theme) => {
      const cur = (await local.getSettings()).settings;
      await local.saveSettings({ ...cur, ui: { ...cur.ui, theme } });
    },
    onSettings: () => runSettings(local, tuiOptions(local, p, 'wide')),
  });
  const now = loadSettings(HOME).settings;
  if (choice && choice !== now.agents.defaultMain) {
    try {
      saveSettings({ ...now, agents: { ...now.agents, defaultMain: choice } }, HOME);
    } catch { /* segue sem gravar */ }
  }
  return choice;
}

/** Janela do tmux de um projeto (pela opção @zproj). */
function selectProjectWindow(projectId: string): void {
  const line = tmux('list-windows', '-a', '-F', '#{window_id} #{@zproj}').stdout.split('\n').find((l) => l.endsWith(` ${projectId}`));
  if (line) tmux('select-window', '-t', line.split(' ')[0]);
}

async function openInRunningHub(path: string): Promise<boolean> {
  const api = await connectHub();
  if (!api) return false;
  const v = await api.openProject(path);
  api.close();
  if (process.env.TMUX) selectProjectWindow(v.id);
  else process.stdout.write(`Projeto aberto numa aba nova do zAgent: ${v.name} (${v.path})\n`);
  return true;
}

/**
 * Um zAgent já roda numa sessão do tmux (desanexada com Ctrl+b d, ou aberta em outro terminal): abre o
 * projeto numa aba de lá e anexa. Um segundo hub veria o projeto só para leitura (a trava é do primeiro).
 */
async function attachRunningHub(path: string): Promise<boolean> {
  const h = findHub();
  if (!h?.session || tmux('has-session', '-t', h.session).status !== 0) return false;
  const api = await connectHub();
  if (!api) return false;
  const v = await api.openProject(path);
  api.close();
  selectProjectWindow(v.id);
  if (process.env.TMUX) {
    tmux('switch-client', '-t', h.session);
    return true;
  }
  spawnSync('tmux', ['-u', 'attach-session', '-t', h.session], { stdio: 'inherit' });
  if (tmux('has-session', '-t', h.session).status === 0) {
    process.stdout.write(`O zAgent continua rodando em segundo plano. Para voltar: tmux attach -t ${h.session}\n`);
  }
  return true;
}

async function runAll(p: Parsed): Promise<void> {
  // Já dentro de uma sessão do zAgent: abre o projeto numa aba nova desta sessão.
  if (process.env.ZAGENT_HUB_SOCK && (await openInRunningHub(p.cwd))) return;
  if (!process.env.ZAGENT_HUB_SOCK && (await attachRunningHub(p.cwd))) return;
  const agent = await chooseAgent(p);
  if (!agent) return;
  p.agent = agent;
  const version = tmuxVersion();
  if (version === null || version < 3.2) {
    process.stderr.write(
      (version === null ? 'tmux não encontrado' : `tmux ${version} é antigo (o zAgent precisa do 3.2 ou mais novo)`) +
        ', então vou abrir só o monitor aqui.\n' +
        `Abra OUTRO terminal nesta mesma pasta e rode:  zagent ${agent}\n\n` +
        (process.platform === 'win32'
          ? 'Dica: no Windows Terminal, Alt+Shift+D divide a janela.\n'
          : 'Dica: instale o tmux (brew install tmux / apt install tmux) para abrir tudo junto.\n'),
    );
    await new Promise((r) => setTimeout(r, 2500));
    return runMonitorCmd(p);
  }

  secureDir(RUN);
  const settings = loadSettings(HOME).settings;
  const session = `zagent-${process.pid}`;
  const ready = join(RUN, `ready-${process.pid}.json`);
  rmSync(ready, { force: true });
  const cols = process.stdout.columns || 200;
  const rows = process.stdout.rows || 50;
  const layout = p.layout ?? (settings.ui.layout !== 'auto' ? settings.ui.layout : cols < 110 ? 'narrow' : 'wide');
  const args = [
    process.argv[1], 'hub', '--session', session, '--open', p.cwd, '--ready-file', ready, '--agent', agent, '--layout', layout,
    ...(p.terminal === false ? ['--no-terminal'] : []), ...p.flagArgs, '--', ...p.extra,
  ];
  const hubLog = join(HOME, 'hub.log');
  const logFd = openSync(hubLog, 'a', 0o600);
  const logStart = fstatSync(logFd).size;
  // COLORTERM entra no ambiente da sessão (sem ele, tudo cai em 256 cores).
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: { ...process.env, ZAGENT_COLS: String(cols), ZAGENT_ROWS: String(rows), ZAGENT_LAYOUT: layout },
  });
  child.unref();

  let ok = false;
  for (let i = 0; i < 150 && !ok; i++) {
    await new Promise((res) => setTimeout(res, 100));
    ok = existsSync(ready);
  }
  rmSync(ready, { force: true });
  if (!ok) die(`O zAgent não iniciou a tempo. Veja ${join(HOME, 'hub.log')}.`);

  if (process.env.TMUX) {
    tmux('switch-client', '-t', session);
  } else {
    spawnSync('tmux', ['-u', 'attach-session', '-t', session], { stdio: 'inherit' });
    // Desanexou (Ctrl+B d)? Então o zAgent continua rodando: só avisa como voltar.
    if (tmux('has-session', '-t', session).status === 0) {
      process.stdout.write(`O zAgent continua rodando em segundo plano. Para voltar: tmux attach -t ${session}\n`);
    } else if (hubErrorSince(hubLog, logStart)) {
      process.stderr.write(`O zAgent fechou por causa de um erro. Detalhes em: ${hubLog}\n`);
    } else if (!p.noIntro) {
      await runOutro({ theme: loadSettings(HOME).settings.ui.theme });
    }
  }
}

/** O hub registrou erro (stack trace) no log desde o início desta sessão? */
function hubErrorSince(file: string, from: number): boolean {
  try {
    const fd = openSync(file, 'r');
    try {
      const len = Math.max(0, fstatSync(fd).size - from);
      const buf = Buffer.alloc(Math.min(len, 1 << 20));
      readSync(fd, buf, 0, buf.length, from);
      return /\b\w*Error\b[:\s]|^\s+at /m.test(buf.toString('utf8'));
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

async function runOpen(p: Parsed): Promise<void> {
  const path = p.openPath ?? p.cwd;
  if (!existsSync(path)) die(`Pasta não existe: ${path}`);
  if (await openInRunningHub(path)) return;
  // Nenhum zAgent rodando: abre um novo nesta pasta.
  return runAll({ ...p, cwd: path });
}

// ------------------------------------------------------------------ zagent clean
async function runClean(p: Parsed): Promise<void> {
  const root = await repoRoot(p.cwd);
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

// ------------------------------------------------------------------ containers
async function runContainers(p: Parsed): Promise<void> {
  const rtName = process.env.ZAGENT_CONTAINER_RUNTIME === 'podman' ? 'podman' : 'docker';
  const out = process.stdout;
  let l: Leftovers;
  try {
    l = await listLeftovers(rtName);
  } catch (e) {
    die(`Não consegui falar com o ${rtName}: ${String((e as Error).message).split('\n')[0]}`);
  }
  out.write(`Containers do zAgent rodando agora: ${l.live}\n`);
  out.write(`Órfãos: ${l.orphans.length ? '' : 'nenhum'}\n`);
  for (const c of l.orphans) out.write(`  ${c.name} (${c.state}${c.owner ? `, dono ${c.owner} não está mais rodando` : ', sem dono: versão 0.3.0'})\n`);
  out.write(`Volumes de $HOME: ${l.volumes.length ? '' : 'nenhum'}\n`);
  for (const v of l.volumes) out.write(`  ${v}\n`);
  if (!p.yes && !p.volumes) {
    out.write('\nNada foi apagado. --yes apaga os órfãos; --volumes apaga também os volumes sem uso (perde a sessão salva da CLI).\n');
    return;
  }
  const r = await removeLeftovers(l, rtName, { unowned: true, volumes: p.volumes === true });
  out.write(`\nApagados: ${r.removed.length ? r.removed.join(', ') : 'nenhum'}\n`);
  for (const k of r.kept) out.write(`Mantido: ${k}\n`);
}

// ------------------------------------------------------------------ main
const p = parse(process.argv.slice(2));
const fail = (e: unknown) => die(String((e as Error)?.stack ?? e));
switch (p.cmd) {
  case 'help':
    process.stdout.write(HELP + '\n');
    break;
  case 'clean':
    runClean(p).catch((e) => die(String((e as Error)?.message ?? e)));
    break;
  case 'containers':
    runContainers(p).catch((e) => die(String((e as Error)?.message ?? e)));
    break;
  case 'monitor':
    runMonitorCmd(p).catch(fail);
    break;
  case 'claude':
  case 'opencode':
    runAttach(p, p.cmd).catch(fail);
    break;
  case 'hub':
    runHub(p).catch(fail);
    break;
  case 'main':
    runMain(p).catch(fail);
    break;
  case 'open':
    runOpen(p).catch(fail);
    break;
  default:
    runAll(p).catch(fail);
}
