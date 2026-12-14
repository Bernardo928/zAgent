// Execução em container (v0.3, docs/plano-container.md): cada agente paralelo roda num container Docker
// (ou Podman) que não enxerga o que é seu: nem $HOME, nem ~/.zagent/run (tokens), nem o socket do tmux,
// nem o docker.sock. É o que fecha a brecha de aprovação: lá dentro não há token do hub para ler.
//
// Como o trabalho entra e sai, sem montar o .git do projeto (um hook plantado rodaria na sua máquina):
// - o host continua com o worktree de sempre (.zagent/worktrees/<dir>, branch zagent/<dir>): merges, diff
//   e integração não mudam;
// - na largada, o HEAD desse worktree vai por `git bundle` (só leitura) e o container clona em /work;
// - quando o agente sai, o próprio container commita o que ficou sem commit e grava um bundle com os
//   commits novos; o host importa com fsck dos objetos e só avança a branch (ff), sem hooks.
//
// Sem queda silenciosa: sem Docker/Podman (ou sem a imagem), o agente não roda e o card diz por quê.
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chownSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { AgentRef, ExecutionTarget, Launch, Workspace } from '../backends/types';
import { NO_HOOKS, createWorktree, git, repoRoot, slug } from '../orchestrator/git';
import { pidAlive } from '../store/lock';
import { allowList, hostOfUrl, startEgressProxy } from './egress';
import { secureDir } from '../util/secret';

/** O container não está disponível: o agente não roda (e nunca cai para o modo Terminal). */
export class ContainerUnavailable extends Error {}

export interface ContainerOptions {
  /** Pasta do host para os arquivos de entrada/saída de cada agente (0700). Ex.: ~/.zagent/containers. */
  base: string;
  /** 'docker' (padrão) ou 'podman'. ZAGENT_CONTAINER_RUNTIME sobrescreve. */
  runtime?: 'docker' | 'podman';
  /** Executável do runtime (testes). Padrão: o nome do runtime, pelo PATH. */
  runtimeBin?: string;
  /** Imagem (sandbox/Dockerfile). Padrão: zagent-sandbox. */
  image?: string;
  /** Host MCP do hub: a porta e como abrir o acesso pela rede do container (só as rotas /agent/<id>). */
  mcp?: { port: () => number | undefined; listen: (host: string) => Promise<void> };
  /**
   * Pasta dist/ do zAgent no host (guard-hook.js, opencode-plugin.js). Entra só leitura em /zagent/dist.
   * Padrão: a pasta do bundle que está rodando.
   */
  distDir?: string;
  /** uid:gid dentro do container. Padrão: o seu (o root vira 1000:1000; a imagem recusa UID 0). */
  user?: string;
  /**
   * Rede do container (lida a cada agente). 'open': a rede padrão do runtime, com internet.
   * 'api': rede interna sem rota para fora; só sai pelo proxy do zAgent, para os hosts liberados.
   */
  network?: () => 'open' | 'api';
  /** Hosts extras liberados no modo 'api' ("host" = porta 443, ou "host:porta"). */
  allowHosts?: () => string[];
  /** Erros e bloqueios do proxy de saída. */
  log?: (msg: string) => void;
}

/** Rede interna do modo 'api' (criada com --internal: sem rota para fora). */
export const EGRESS_NETWORK = 'zagent-egress';
/** Liberados sempre no modo 'api': a API do Claude. O resto vem de workers.allowHosts e das *_BASE_URL. */
export const DEFAULT_API_HOSTS = ['api.anthropic.com'];
const BASE_URL_VARS = ['ANTHROPIC_BASE_URL', 'OPENAI_BASE_URL'];

/** O que o runtime respondeu: onde o container acha o host. */
interface RuntimeInfo {
  /** Endereço do host visto do container (gateway da rede padrão, ou host.docker.internal). */
  host: string;
  /** true = o hub precisa escutar nesse IP (Linux); false = o runtime encaminha para o 127.0.0.1 do host. */
  listen: boolean;
  /** IP do host onde o hub escuta quando `host` é um nome (Podman sem root: host.containers.internal). */
  bind?: string;
}

/** IPv4 da interface da rota padrão (é para ele que o Podman sem root aponta host.containers.internal). */
export function defaultRouteIPv4(routeTable?: string): string | undefined {
  let table = routeTable;
  if (table === undefined) {
    try {
      table = readFileSync('/proc/net/route', 'utf8');
    } catch {
      return undefined;
    }
  }
  const iface = table
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .find((f) => f[1] === '00000000' && (parseInt(f[3] ?? '0', 16) & 1) === 1)?.[0];
  if (!iface) return undefined;
  return networkInterfaces()[iface]?.find((a) => a.family === 'IPv4' && !a.internal)?.address;
}

interface Run {
  name: string;
  dir: string;
  proc: ChildProcess;
  ws: Workspace;
  /** Resolve quando o container saiu e o trabalho foi importado (ou não havia nada). */
  imported: Promise<{ leftover: boolean; error?: string }>;
}

/** Caminhos dentro do container. */
export const IN = '/zagent/in';
export const OUT = '/zagent/out';
export const WORK = '/work';
export const DIST = '/zagent/dist';
/** Dono dos containers abertos por este processo (máquina:pid). */
export const OWNER = `${hostname()}:${process.pid}`;
/** Prefixo dos volumes de $HOME do container (um por projeto). */
export const HOME_VOLUME = 'zagent-home-';
/** Node da imagem (node:22-bookworm-slim). */
const NODE = '/usr/local/bin/node';

/**
 * Roda dentro do container. Prepara o clone, roda a CLI repassando o SIGTERM do `docker stop`, e no fim
 * commita as sobras e grava o bundle com os commits novos. Hooks desligados nos commits do zAgent.
 */
export const WRAPPER = `#!/bin/bash
set -u
out=${OUT}
cd ${WORK} || { echo 'zagent: sem a pasta ${WORK} no container' >&2; exit 96; }
if [ "\${ZAGENT_NO_GIT:-0}" != 1 ]; then
  git init -q -b zagent-work . \\
    && git fetch -q ${IN}/work.bundle HEAD \\
    && git reset -q --hard FETCH_HEAD \\
    || { echo 'zagent: não consegui preparar o clone do projeto no container' >&2; exit 97; }
fi
"$@" <&0 &
pid=$!
trap 'kill -TERM "$pid" 2>/dev/null' TERM INT HUP
code=0
while :; do
  wait "$pid"; code=$?
  kill -0 "$pid" 2>/dev/null || break
done
trap - TERM INT HUP
if [ "\${ZAGENT_NO_GIT:-0}" != 1 ]; then
  g() { git -c core.hooksPath=/dev/null -c commit.gpgsign=false "$@"; }
  if [ -n "$(g status --porcelain 2>/dev/null)" ]; then
    g add -A && g commit -q --no-verify -m "zagent(\${ZAGENT_AGENT:-agente}): trabalho não commitado do agente" && : > "$out/leftover"
  fi
  if [ "$(g rev-parse HEAD 2>/dev/null)" != "\${ZAGENT_BASE:-}" ]; then
    g bundle create -q "$out/work.bundle.tmp" HEAD "^\${ZAGENT_BASE}" 2>/dev/null && mv -f "$out/work.bundle.tmp" "$out/work.bundle"
  fi
fi
exit "$code"
`;

/** Troca cada caminho/endereço do host pelo do container (o mais longo primeiro). */
export function mapper(pairs: Array<[string, string]>): (s: string) => string {
  const list = pairs.filter(([a]) => a).sort((a, b) => b[0].length - a[0].length);
  return (s) => {
    for (const [from, to] of list) s = s.split(from).join(to);
    return s;
  };
}

/** Recusa caminho que quebraria o `-v origem:destino`. */
function mountable(p: string): string {
  if (/[:,\n]/.test(p)) throw new ContainerUnavailable(`O caminho ${p} tem ":" ou ",": não dá para montar no container.`);
  return p;
}

/** A pasta está dentro de um repositório git? (subindo até a raiz). */
function insideGit(dir: string): boolean {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) return true;
    if (dirname(d) === d) return false;
  }
}

type RunPlanEgress = { network: string; proxy: string; gateway: string };

export interface RunPlan {
  /** Argumentos do `docker run` (sem o executável). */
  args: string[];
  /** Ambiente do processo `docker` (os valores vão por aqui; no comando só os nomes). */
  env: Record<string, string>;
  /** Arquivos a gravar na pasta de entrada (caminho relativo a ela) e o stdin já traduzido. */
  files: Array<{ rel: string; content: string; mode: number }>;
  stdin: string;
  /** Volume do $HOME do container (criado antes, com o rótulo zagent=1). */
  home: string;
}

/**
 * Monta o `docker run` de um agente (puro: os testes conferem as flags). Nada do host entra além de
 * `dir/in` (só leitura), `dir/out` e, sem git, a pasta do projeto.
 */
export function planRun(o: {
  launch: Launch;
  ws: Workspace;
  agent: AgentRef;
  name: string;
  dir: string;
  image: string;
  runtime: 'docker' | 'podman';
  user: string;
  info: RuntimeInfo;
  mcpPort?: number;
  /** Pasta dist/ do zAgent (hook da guarda, plugin do OpenCode): montada só leitura. */
  distDir?: string;
  base?: string;
  identity?: { name?: string; email?: string };
  /** Valores das variáveis repassadas pelo nome (normalmente process.env). */
  hostEnv?: Record<string, string | undefined>;
  /** Modo 'api': rede interna e o proxy de saída (no gateway dela). */
  egress?: { network: string; proxy: string; gateway: string };
}): RunPlan {
  const { launch, ws, agent } = o;
  const pairs: Array<[string, string]> = [[ws.cwd, WORK], [process.execPath, NODE]];
  if (o.distDir) pairs.push([o.distDir, DIST]);
  if (o.mcpPort) {
    for (const h of ['127.0.0.1', 'localhost']) pairs.push([`http://${h}:${o.mcpPort}`, `http://${o.info.host}:${o.mcpPort}`]);
  }
  const files: RunPlan['files'] = [];
  launch.files.forEach((f, i) => {
    const rel = `files/${i}-${basename(f.path)}`;
    pairs.push([f.path, `${IN}/${rel}`]);
    files.push({ rel, content: f.content, mode: f.mode ?? 0o600 });
  });
  const map = mapper(pairs);
  for (const f of files) f.content = map(f.content);

  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(launch.env)) env[k] = map(v);
  env.ZAGENT_AGENT = agent.name;
  if (ws.isolated) env.ZAGENT_BASE = o.base ?? '';
  else env.ZAGENT_NO_GIT = '1';
  if (o.identity?.name) env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = o.identity.name;
  if (o.identity?.email) env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = o.identity.email;
  if (o.egress) {
    // Toda saída pelo proxy; o MCP do zAgent (no gateway) vai direto. Sem rota, quem ignorar o proxy fica sem rede.
    for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) env[k] = o.egress.proxy;
    env.NO_PROXY = env.no_proxy = `${o.egress.gateway},localhost,127.0.0.1`;
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  }
  // Login da CLI: só pelo nome (o valor sai do ambiente do processo docker, nunca do comando).
  for (const n of launch.passEnv ?? []) {
    const v = o.hostEnv?.[n];
    if (v !== undefined && env[n] === undefined) env[n] = v;
  }

  const bin = launch.bin === process.execPath ? NODE : basename(launch.bin);
  const home = `${HOME_VOLUME}${createHash('sha256').update(ws.cwd).digest('hex').slice(0, 16)}`;
  const args = [
    'run', '--rm', '-i', '--init',
    '--name', o.name,
    '--label', 'zagent=1',
    '--label', `zagent.agent=${slug(agent.name)}`,
    // Quem abriu: um container cujo dono morreu (hub derrubado) é órfão e sai na próxima limpeza.
    '--label', `zagent.owner=${OWNER}`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--pids-limit', '2048',
    '--user', o.user,
    ...(o.runtime === 'podman' ? ['--userns=keep-id'] : []),
    // Rede padrão (bridge) ou a interna do modo 'api'. Nunca --network host, que abriria os serviços locais.
    ...(o.egress ? ['--network', o.egress.network] : []),
    '-v', `${mountable(join(o.dir, 'in'))}:${IN}:ro`,
    '-v', `${mountable(join(o.dir, 'out'))}:${OUT}`,
    // $HOME do container num volume só deste agente: guarda a sessão da CLI para retomar.
    '-v', `${home}:/home/zagent`,
    ...(o.distDir ? ['-v', `${mountable(o.distDir)}:${DIST}:ro`] : []),
    ...(ws.isolated ? ['--mount', `type=volume,dst=${WORK}`] : ['-v', `${mountable(ws.cwd)}:${WORK}`]),
    '-w', WORK,
    ...Object.keys(env).sort().flatMap((k) => ['-e', k]),
    o.image,
    'bash', `${IN}/run.sh`, bin, ...launch.args.map(map),
  ];
  files.push({ rel: 'run.sh', content: WRAPPER, mode: 0o700 });
  return { args, env, files, stdin: map(launch.stdin ?? ''), home };
}

export class ContainerTarget implements ExecutionTarget {
  readonly kind = 'container' as const;
  private runs = new Map<string, Run>();
  private info?: RuntimeInfo;
  private readonly runtime: 'docker' | 'podman';
  private readonly bin: string;
  private readonly image: string;
  private reaped = false;
  /** Modo 'api': gateway da rede interna e o proxy aberto nele. */
  private egress?: Promise<{ gateway: string; proxy: string }>;

  constructor(private o: ContainerOptions) {
    const env = process.env.ZAGENT_CONTAINER_RUNTIME;
    this.runtime = env === 'podman' || env === 'docker' ? env : (o.runtime ?? 'docker');
    this.bin = o.runtimeBin ?? this.runtime;
    this.image = o.image || 'zagent-sandbox';
  }

  private rt(args: string[], timeout = 15000): string {
    return execFileSync(this.bin, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }

  /** Confere o runtime e a imagem; descobre o endereço do host. Lança ContainerUnavailable. */
  check(): RuntimeInfo {
    if (this.info) return this.info;
    if (process.platform === 'win32') throw new ContainerUnavailable('O modo Container ainda não roda no Windows. Troque para Terminal nas configurações.');
    const name = this.runtime === 'podman' ? 'Podman' : 'Docker';
    try {
      this.rt(['version', '--format', '{{.Server.Version}}']);
    } catch (e) {
      const why = (e as NodeJS.ErrnoException).code === 'ENOENT' ? `${name} não está instalado` : `${name} não respondeu (${String((e as Error).message).split('\n')[0]})`;
      throw new ContainerUnavailable(`Modo Container ligado, mas ${why}. O agente não rodou, nem no modo Terminal. Instale/inicie o ${name} ou troque para Terminal nas configurações.`);
    }
    try {
      this.rt(['image', 'inspect', '--format', '{{.Id}}', this.image]);
    } catch {
      throw new ContainerUnavailable(
        `Modo Container ligado, mas a imagem "${this.image}" não existe. Monte com: ${this.runtime} build -t ${this.image} --build-arg USER_UID="$(id -u)" --build-arg USER_GID="$(id -g)" sandbox`,
      );
    }
    let info: RuntimeInfo;
    if (this.runtime === 'podman') {
      const rootless = (() => {
        try {
          return this.rt(['info', '--format', '{{.Host.Security.Rootless}}']) === 'true';
        } catch {
          return true;
        }
      })();
      if (rootless) {
        // Sem root, o Podman (pasta ou slirp4netns) leva host.containers.internal para o IP do host na
        // rota padrão, não para o 127.0.0.1: o hub escuta nesse IP, só para as rotas /agent/<id>.
        const ip = defaultRouteIPv4();
        if (!ip) throw new ContainerUnavailable('Podman sem root: não achei o IP do host na rota padrão, então o agente não teria como falar com o zAgent. O agente não rodou.');
        info = { host: 'host.containers.internal', listen: true, bind: ip };
      } else {
        const gw = this.rt(['network', 'inspect', 'podman', '--format', '{{range .Subnets}}{{.Gateway}} {{end}}'])
          .split(/\s+/)
          .find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
        if (!gw) throw new ContainerUnavailable('Não achei o gateway da rede "podman": o agente não teria como falar com o zAgent.');
        info = { host: gw, listen: true };
      }
    } else {
      const os = (() => {
        try {
          return this.rt(['info', '--format', '{{.OperatingSystem}}']);
        } catch {
          return '';
        }
      })();
      if (/Docker Desktop/i.test(os) || process.platform !== 'linux') info = { host: 'host.docker.internal', listen: false };
      else {
        const gw = this.rt(['network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{.Gateway}} {{end}}'])
          .split(/\s+/)
          .find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
        if (!gw) throw new ContainerUnavailable('Não achei o gateway da rede "bridge" do Docker: o agente não teria como falar com o zAgent.');
        info = { host: gw, listen: true };
      }
    }
    this.info = info;
    return info;
  }

  /** uid:gid do container. O root vira 1000:1000 (a imagem recusa UID 0). */
  private user(): { spec: string; uid: number; gid: number } {
    const spec = this.o.user ?? (() => {
      const uid = process.getuid?.() ?? 1000;
      const gid = process.getgid?.() ?? 1000;
      return uid === 0 ? '1000:1000' : `${uid}:${gid}`;
    })();
    const [u, g] = spec.split(':').map(Number);
    return { spec, uid: u, gid: Number.isFinite(g) ? g : u };
  }

  private mode(): 'open' | 'api' {
    return this.o.network?.() === 'api' ? 'api' : 'open';
  }

  /** Proxy pronto (para o launch, que é síncrono). */
  private ready?: { gateway: string; proxy: string };
  private proxy?: { close(): void };

  /** Fecha o proxy de saída (fim do hub/app; nos testes). */
  close(): void {
    this.proxy?.close();
    this.proxy = this.ready = this.egress = undefined;
  }

  /**
   * Modo 'api': garante a rede interna e abre o proxy de saída no gateway dela (uma vez). Só no Docker
   * Engine do Linux com root: lá o host fica no gateway da rede interna. No Docker Desktop, no Docker sem
   * root e no Podman o host não está nessa rede, e o agente ficaria sem o zAgent e sem a API.
   */
  private startEgress(): Promise<{ gateway: string; proxy: string }> {
    this.egress ??= (async () => {
      const no = (why: string) =>
        new ContainerUnavailable(`Rede só da API ligada, mas ${why}. O agente não rodou. Troque a rede para "aberta" nas configurações ou rode no Docker Engine do Linux.`);
      if (this.runtime !== 'docker' || process.platform !== 'linux') throw no('ela só funciona com o Docker Engine no Linux');
      const os = this.rtSafe(['info', '--format', '{{.OperatingSystem}}']);
      if (/Docker Desktop/i.test(os)) throw no('o Docker Desktop não põe o host na rede interna');
      if (/rootless/i.test(this.rtSafe(['info', '--format', '{{json .SecurityOptions}}']))) throw no('o Docker sem root não põe o host na rede interna');
      const inspect = () => this.rt(['network', 'inspect', EGRESS_NETWORK, '--format', '{{.Internal}} {{range .IPAM.Config}}{{.Gateway}} {{end}}']);
      let out: string;
      try {
        out = inspect();
      } catch {
        this.rt(['network', 'create', '--internal', '--label', 'zagent=1', EGRESS_NETWORK]);
        out = inspect();
      }
      const [internal, ...gws] = out.split(/\s+/);
      // Uma rede com esse nome que não seja interna teria rota para fora: recusa em vez de usar.
      if (internal !== 'true') throw no(`a rede "${EGRESS_NETWORK}" existe e não é interna (apague com: docker network rm ${EGRESS_NETWORK})`);
      const gateway = gws.find((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
      if (!gateway) throw no(`a rede "${EGRESS_NETWORK}" não tem gateway IPv4`);
      const env = process.env;
      const allow = (host: string, port: number) =>
        allowList([...DEFAULT_API_HOSTS, ...BASE_URL_VARS.map((k) => hostOfUrl(env[k]) ?? ''), ...(this.o.allowHosts?.() ?? [])])(host, port);
      const p = await startEgressProxy({ host: gateway, allow, log: this.o.log }).catch((e) => {
        throw no(`não consegui abrir o proxy de saída em ${gateway} (${(e as Error).message})`);
      });
      this.proxy = p;
      this.ready = { gateway, proxy: `http://${gateway}:${p.port}` };
      return this.ready;
    })();
    // Falhou: a próxima tentativa recomeça (o Docker pode ter subido nesse meio tempo).
    this.egress.catch(() => (this.egress = undefined));
    return this.egress;
  }

  private rtSafe(args: string[]): string {
    try {
      return this.rt(args);
    } catch {
      return '';
    }
  }

  async prepare(agent: AgentRef, project: string): Promise<Workspace | null> {
    const info = this.check();
    if (!this.reaped) {
      // Uma vez por processo: tira os containers de um hub que caiu (dono morto nesta máquina).
      this.reaped = true;
      void listLeftovers(this.bin).then((l) => removeLeftovers(l, this.bin, { unowned: false, volumes: false })).catch(() => {});
    }
    // Um IP abre o listener no gateway; um nome (host.docker.internal, host.containers.internal) só
    // passa a ser aceito no cabeçalho Host, e só nas rotas /agent/<id>.
    const api = this.mode() === 'api';
    const mcpHost = api ? (await this.startEgress()).gateway : info.host;
    if (this.o.mcp) {
      const mcp = this.o.mcp;
      const binds = api || !info.bind ? [mcpHost] : [info.bind, mcpHost];
      await Promise.all(binds.map((h) => mcp.listen(h))).catch((e) => {
        throw new ContainerUnavailable(`Não consegui abrir o zAgent para a rede do container (${binds.join(', ')}): ${(e as Error).message}. O agente não rodou.`);
      });
    }
    const top = await repoRoot(project);
    if (!top) return null;
    return createWorktree(top, `${slug(agent.name)}-${agent.id}`);
  }

  launch(launch: Launch, ws: Workspace, agent: AgentRef): ChildProcess {
    let info = this.check();
    let egress: RunPlanEgress | undefined;
    if (this.mode() === 'api') {
      if (!this.ready) throw new ContainerUnavailable('Rede só da API: o proxy de saída não abriu (ligue "isolar" para o agente passar pela preparação). O agente não rodou.');
      egress = { network: EGRESS_NETWORK, ...this.ready };
      info = { host: this.ready.gateway, listen: true };
    }
    if (this.o.mcp) for (const h of info.bind ? [info.bind, info.host] : [info.host]) void this.o.mcp.listen(h).catch(() => {});
    if (!ws.isolated && insideGit(ws.cwd)) {
      // Montar o checkout (com o .git) deixaria o agente plantar um hook que roda na sua máquina.
      throw new ContainerUnavailable('No modo Container o agente precisa do worktree isolado (configuração "isolar" ligada).');
    }
    secureDir(this.o.base);
    const dir = join(this.o.base, agent.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, 'in', 'files'), { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, 'out'), { mode: 0o700 });

    let base = '';
    let identity: { name?: string; email?: string } = {};
    if (ws.isolated) {
      const g = (a: string[]) => execFileSync('git', a, { cwd: ws.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      base = g(['rev-parse', 'HEAD']);
      g(['bundle', 'create', '-q', join(dir, 'in', 'work.bundle'), 'HEAD']);
      const cfg = (k: string) => {
        try {
          return g(['config', k]) || undefined;
        } catch {
          return undefined;
        }
      };
      identity = { name: cfg('user.name') ?? 'zAgent', email: cfg('user.email') ?? 'zagent@localhost' };
    }
    const distDir = this.o.distDir ?? (typeof __dirname === 'string' ? __dirname : process.cwd());
    const hasDist = existsSync(join(distDir, 'guard-hook.js'));
    const user = this.user();
    const name = `zagent-${slug(agent.name)}-${agent.id}-${randomBytes(3).toString('hex')}`;
    const plan = planRun({
      launch, ws, agent, name, dir, image: this.image, runtime: this.runtime, user: user.spec, info,
      mcpPort: this.o.mcp?.port(), distDir: hasDist ? distDir : undefined, base, identity,
      hostEnv: process.env, egress,
    });
    for (const f of plan.files) writeFileSync(join(dir, 'in', f.rel), f.content, { mode: f.mode, flag: 'wx' });
    // Volume com rótulo, para `zagent containers` achar e apagar. Se já existe, nada muda.
    try {
      this.rt(['volume', 'create', '--label', 'zagent=1', plan.home]);
    } catch { /* o docker run cria sem rótulo; o nome basta para achar */ }
    // Outro uid no container (o host é root): a pasta passa a ser dele.
    if (process.getuid?.() === 0 && user.uid !== 0) chownTree(dir, user.uid, user.gid);

    // Ambiente do processo docker: só o necessário para ele rodar + as variáveis que vão pelo nome.
    const keep = ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR', 'CONTAINER_HOST', 'LANG'];
    const env: Record<string, string> = {};
    for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    Object.assign(env, plan.env);
    const proc = spawn(this.bin, plan.args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(plan.stdin);

    const imported = new Promise<{ leftover: boolean; error?: string }>((res) => {
      const done = () =>
        this.importWork(dir, ws, agent).then(res, (e) =>
          res({ leftover: false, error: `não importei o trabalho do container (${String((e as Error)?.message ?? e).split('\n')[0]}); o bundle ficou em ${dir}` }),
        );
      proc.once('exit', done);
      proc.once('error', () => res({ leftover: false }));
    });
    this.runs.set(agent.id, { name, dir, proc, ws, imported });
    return proc;
  }

  /** `docker stop` (SIGTERM e prazo): o container commita e grava o bundle antes de sair. */
  stop(proc: ChildProcess, agent: AgentRef): void {
    const r = this.runs.get(agent.id);
    if (!r || r.proc !== proc) {
      proc.kill('SIGTERM');
      return;
    }
    execFile(this.bin, ['stop', '-t', '15', r.name], () => {});
    setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        execFile(this.bin, ['kill', r.name], () => {});
        setTimeout(() => proc.kill('SIGKILL'), 5000).unref();
      }
    }, 25000).unref();
  }

  /** Espera o container sair e importar os commits. true = o container commitou sobras do agente. */
  async collect(_ws: Workspace, agent: AgentRef): Promise<boolean> {
    const r = this.runs.get(agent.id);
    if (!r) return false;
    const timer = setTimeout(() => this.stop(r.proc, agent), 60_000);
    try {
      const res = await r.imported;
      if (res.error) throw new Error(res.error);
      return res.leftover;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Apaga os arquivos com token (config da CLI) assim que o agente termina. */
  dispose(agent: AgentRef): void {
    const r = this.runs.get(agent.id);
    if (r) rmSync(join(r.dir, 'in', 'files'), { recursive: true, force: true });
  }

  /**
   * Importa o bundle do container para a branch do agente: objetos conferidos (index-pack --strict) e só avanço (ff), sem ler
   * config nem hooks de lá. Se a importação falhar, a pasta fica para recuperar à mão.
   */
  private async importWork(dir: string, ws: Workspace, agent: AgentRef): Promise<{ leftover: boolean }> {
    const out = join(dir, 'out');
    const leftover = existsSync(join(out, 'leftover'));
    rmSync(join(dir, 'in', 'files'), { recursive: true, force: true });
    if (!ws.isolated) {
      rmSync(dir, { recursive: true, force: true });
      return { leftover: false };
    }
    const src = join(out, 'work.bundle');
    let fd: number;
    try {
      fd = openSync(src, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch {
      rmSync(dir, { recursive: true, force: true });
      return { leftover: false }; // sem commits novos (ou parado à força)
    }
    const bundle = join(dir, 'work.bundle');
    try {
      if (!fstatSync(fd).isFile()) throw new Error('o bundle do container não é um arquivo comum');
      writeFileSync(bundle, readFileSync(fd), { mode: 0o600 });
    } finally {
      closeSync(fd);
    }
    await importBundle(bundle, ws.cwd);
    rmSync(dir, { recursive: true, force: true });
    return { leftover };
  }
}

export interface Leftovers {
  /** Containers do zAgent que ninguém controla: o dono morreu, ou não tem dono (versão 0.3.0). */
  orphans: Array<{ id: string; name: string; state: string; owner?: string }>;
  /** Containers de um zAgent vivo (não mexe). */
  live: number;
  /** Volumes de $HOME dos containers (zagent-home-*). */
  volumes: string[];
}

const run = (bin: string, args: string[]) =>
  new Promise<string>((res, rej) =>
    execFile(bin, args, { encoding: 'utf8', timeout: 30000 }, (e, out) => (e ? rej(e) : res(String(out).trim()))),
  );

/** Lista o que sobrou do modo Container: containers órfãos e volumes de $HOME. */
export async function listLeftovers(bin = 'docker'): Promise<Leftovers> {
  // No podman, .Labels é um mapa; no docker, .Label "x" lê um rótulo.
  const label = /podman/.test(basename(bin)) ? '{{index .Labels "zagent.owner"}}' : '{{.Label "zagent.owner"}}';
  const rows = (await run(bin, ['ps', '-a', '--filter', 'label=zagent=1', '--format', `{{.ID}}\t{{.Names}}\t{{.State}}\t${label}`]))
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [id, name, state, owner] = l.split('\t');
      return { id, name, state, owner: owner || undefined };
    });
  const me = hostname();
  const orphans: Leftovers['orphans'] = [];
  let live = 0;
  for (const r of rows) {
    const m = /^(.*):(\d+)$/.exec(r.owner ?? '');
    // Dono em outra máquina (Docker remoto): não dá para saber se está vivo; fica.
    if (m && (m[1] !== me || pidAlive(Number(m[2])))) live++;
    else orphans.push(r);
  }
  const volumes = (await run(bin, ['volume', 'ls', '-q', '--filter', `name=${HOME_VOLUME}`]))
    .split('\n')
    .filter((v) => v.startsWith(HOME_VOLUME));
  return { orphans, live, volumes };
}

/**
 * Remove os órfãos (os sem dono só com `unowned`) e, com `volumes`, os volumes de $HOME que nenhum
 * container usa (o runtime recusa apagar volume em uso). Apagar o volume perde a sessão salva da CLI.
 */
export async function removeLeftovers(
  l: Leftovers,
  bin = 'docker',
  o: { unowned: boolean; volumes: boolean },
): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  for (const c of l.orphans) {
    if (!c.owner && !o.unowned) continue;
    await run(bin, ['rm', '-f', c.id]).then(() => removed.push(c.name), () => kept.push(c.name));
  }
  if (o.volumes) {
    for (const v of l.volumes) await run(bin, ['volume', 'rm', v]).then(() => removed.push(v), () => kept.push(`${v} (em uso)`));
  }
  return { removed, kept };
}

/** Roda o git com `input` na entrada padrão (sem bloquear o processo). */
function gitInput(args: string[], cwd: string, input: Buffer): Promise<void> {
  return new Promise((res, rej) => {
    const p = spawn('git', args, { cwd, stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    p.stderr!.on('data', (c) => (err = (err + c).slice(-2000)));
    p.on('error', rej);
    p.on('close', (code) => (code === 0 ? res() : rej(new Error(err.trim().split('\n').pop() || `git ${args[0]} saiu com ${code}`))));
    p.stdin!.on('error', () => {});
    p.stdin!.end(input);
  });
}

/**
 * Lê um bundle v2 feito pelo container e avança o HEAD de `cwd` até o commit dele. O `git fetch` de um
 * bundle não aplica o fetch.fsckObjects (conferido no git 2.43): o pacote vai direto ao
 * `index-pack --strict`, que recusa objeto malformado ou link quebrado.
 */
export async function importBundle(bundle: string, cwd: string): Promise<void> {
  const data = readFileSync(bundle);
  const end = data.indexOf('\n\n');
  if (end < 0) throw new Error('bundle sem cabeçalho');
  const [sig, ...lines] = data.subarray(0, end).toString('utf8').split('\n');
  if (sig !== '# v2 git bundle') throw new Error('formato de bundle inesperado');
  const sha = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
  let head = '';
  for (const l of lines) {
    if (l.startsWith('-')) {
      const pre = l.slice(1).split(' ')[0];
      if (!sha.test(pre)) throw new Error('pré-requisito inválido no bundle');
      await git(['cat-file', '-e', `${pre}^{commit}`], cwd).catch(() => {
        throw new Error('o bundle depende de um commit que não está aqui');
      });
    } else {
      const [id, name, ...rest] = l.split(' ');
      if (!sha.test(id) || name !== 'HEAD' || rest.length || head) throw new Error('o bundle deveria ter só o HEAD');
      head = id;
    }
  }
  if (!head) throw new Error('bundle sem HEAD');
  await gitInput(['index-pack', '--stdin', '--fix-thin', '--strict'], cwd, data.subarray(end + 2));
  await git([...NO_HOOKS, 'merge', '--ff-only', '--quiet', head], cwd);
}

function chownTree(p: string, uid: number, gid: number): void {
  chownSync(p, uid, gid);
  if (statSync(p).isDirectory()) for (const e of readdirSync(p)) chownTree(join(p, e), uid, gid);
}
