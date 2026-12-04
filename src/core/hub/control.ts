// Socket Unix de controle do hub (em ~/.zagent/run/, pasta 0700 do seu usuário; sem TCP).
// Protocolo: uma mensagem JSON por linha, até 1 MiB.
//   pedido:   { id, m, a: [...] }          resposta: { id, ok: true, r } | { id, ok: false, e }
//   evento:   { ev: HubEvent }              (depois de { m: 'subscribe' })
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { SettingsSchema } from '../settings/schema';
import { secureDir, tokenEquals } from '../util/secret';
import type { HubEvent } from './api';
import type { Hub } from './hub';

export const MAX_LINE = 1024 * 1024;

const pid = z.string().min(1).max(64);
const aid = z.string().min(1).max(64);
const force = z.object({ force: z.boolean().optional() }).strict().optional();

/** Métodos aceitos e os argumentos de cada um. Qualquer outro é recusado. */
export const METHODS = {
  ping: z.tuple([]),
  hubInfo: z.tuple([]),
  subscribe: z.tuple([]),
  projects: z.tuple([]),
  agents: z.tuple([pid]).or(z.tuple([pid, z.object({ archived: z.boolean().optional() }).strict()])),
  feed: z.tuple([pid, aid]).or(z.tuple([pid, aid, z.number().int().min(1).max(5000)])),
  board: z.tuple([pid]),
  spawn: z.tuple([pid, z.object({ name: z.string().max(64), task: z.string().min(1).max(100_000) }).strict()]),
  stop: z.tuple([pid, aid]),
  continueAgent: z.tuple([pid, aid, z.string().min(1).max(100_000)]),
  resume: z.tuple([pid, aid]).or(z.tuple([pid, aid, z.string().max(100_000)])),
  archive: z.tuple([pid, aid]),
  integrate: z.tuple([pid]).or(z.tuple([pid, z.object({ verify: z.boolean().optional(), instructions: z.string().max(20_000).optional() }).strict()])),
  diff: z.tuple([pid, aid]),
  mergePreview: z.tuple([pid, aid]),
  merge: z.tuple([pid, aid]),
  remove: z.tuple([pid, aid]).or(z.tuple([pid, aid, force])),
  cleanPlan: z.tuple([pid]),
  clean: z.tuple([pid]).or(z.tuple([pid, z.object({ force: z.boolean().optional(), ids: z.array(z.string().max(255)).max(500).optional() }).strict()])),
  approvals: z.tuple([]),
  reviewing: z.tuple([]),
  agentsInfo: z.tuple([]),
  answerApproval: z.tuple([z.string().min(1).max(128), z.boolean()]).or(z.tuple([z.string().min(1).max(128), z.boolean(), z.string().max(2000)])),
  openProject: z.tuple([z.string().min(1).max(4096)]),
  closeProject: z.tuple([pid]),
  getSettings: z.tuple([]),
  saveSettings: z.tuple([SettingsSchema]),
  /** Endpoint MCP do agente principal do projeto (só para o invólucro `zagent main`). */
  mainEndpoint: z.tuple([pid]),
  /** O agente principal do projeto saiu (/exit): fecha o projeto. */
  mainExited: z.tuple([pid]),
} as const;

export type Method = keyof typeof METHODS;

/**
 * Escopo do token. `full`: tudo (monitores). `main`: só o que o invólucro do agente principal e o
 * `zagent open`/`claude` precisam; nada de aprovar comandos, mudar configurações ou mexer em agentes.
 */
export type Scope = 'full' | 'main';
const MAIN_SCOPE = new Set<string>(['ping', 'hubInfo', 'mainEndpoint', 'mainExited', 'openProject']);
const Auth = z.object({ id: z.number().int(), m: z.literal('auth'), a: z.tuple([z.string().min(1).max(200)]) }).strict();
const Request = z.object({ id: z.number().int(), m: z.string().max(64), a: z.array(z.unknown()).max(8).default([]) }).strict();

export interface ControlServer {
  path: string;
  /** Token de escopo total (só para os monitores; nunca no ambiente de um agente). */
  token: string;
  /** Token de escopo restrito (invólucro do principal, `zagent open`, `zagent claude`). */
  mainToken: string;
  close(): void;
}

function serve(hub: Hub, sock: Socket, tokens: Record<Scope, string>): void {
  let buf = '';
  let unsub: (() => void) | undefined;
  let scope: Scope | null = null;
  const send = (obj: unknown) => {
    if (!sock.destroyed) sock.write(JSON.stringify(obj) + '\n');
  };
  const handle = async (line: string) => {
    let id = -1;
    try {
      const raw = JSON.parse(line);
      if (scope === null) {
        // Primeira mensagem: { m: 'auth', a: [token] }. Sem ela (ou com token errado), a conexão cai.
        const auth = Auth.safeParse(raw);
        const got = auth.success ? auth.data.a[0] : '';
        scope = tokenEquals(got, tokens.full) ? 'full' : tokenEquals(got, tokens.main) ? 'main' : null;
        if (!scope) {
          send({ id: auth.success ? auth.data.id : -1, ok: false, e: 'não autorizado' });
          sock.destroy();
          return;
        }
        send({ id: auth.data!.id, ok: true, r: scope });
        return;
      }
      const req = Request.parse(raw);
      id = req.id;
      if (!Object.hasOwn(METHODS, req.m)) throw new Error(`método desconhecido: ${req.m}`);
      if (scope !== 'full' && !MAIN_SCOPE.has(req.m)) throw new Error(`não autorizado: ${req.m}`);
      const m = req.m as Method;
      const args = METHODS[m].parse(req.a) as unknown[];
      let r: unknown;
      switch (m) {
        case 'ping':
          r = 'pong';
          break;
        case 'hubInfo':
          r = { hubId: hub.hubId, pid: process.pid, mainAgent: hub.mainAgent, policy: hub.policy, approvalTimeoutSec: hub.settings.guard.approvalTimeoutSec };
          break;
        case 'subscribe':
          unsub ??= hub.subscribe((ev: HubEvent) => send({ ev }));
          r = true;
          break;
        case 'mainEndpoint':
          r = hub.mainEndpoint(args[0] as string);
          break;
        case 'mainExited':
          await hub.closeProject(args[0] as string);
          r = true;
          break;
        default:
          r = await (hub[m] as (...a: unknown[]) => Promise<unknown>).apply(hub, args);
      }
      send({ id, ok: true, r: r ?? null });
    } catch (e) {
      const msg = e instanceof z.ZodError ? 'pedido inválido' : String((e as Error)?.message ?? e).split('\n')[0];
      send({ id, ok: false, e: msg });
    }
  };
  sock.setEncoding('utf8');
  sock.on('data', (chunk: string) => {
    buf += chunk;
    if (buf.length > MAX_LINE && buf.indexOf('\n') < 0) {
      send({ id: -1, ok: false, e: 'mensagem grande demais' });
      sock.destroy();
      return;
    }
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (line.length > MAX_LINE) {
        sock.destroy();
        return;
      }
      if (line.trim()) void handle(line);
    }
  });
  const end = () => unsub?.();
  sock.on('close', end);
  sock.on('error', end);
}

/** Limite do caminho de um socket Unix: 108 bytes no Linux, 104 no macOS; fica uma folga. */
export const SOCK_MAX = 100;

/**
 * Caminho do socket: <runDir>/hub-<id>.sock. Se passar do limite (ZAGENT_HOME longo), usa uma pasta
 * curta em os.tmpdir(), só do seu usuário (0700, nome com o uid e um hash do runDir; secureDir recusa
 * link, arquivo ou pasta de outro usuário). Se nem assim couber, erro que diz a causa.
 */
export function controlSocketPath(runDir: string, hubId: string, tmp = tmpdir()): string {
  const name = `hub-${hubId}.sock`;
  const direct = join(runDir, name);
  if (Buffer.byteLength(direct) <= SOCK_MAX) {
    secureDir(runDir);
    return direct;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  const dir = join(tmp, `zagent-${uid}-${createHash('sha256').update(runDir).digest('hex').slice(0, 12)}`);
  const short = join(dir, name);
  if (Buffer.byteLength(short) > SOCK_MAX) {
    throw new Error(
      `O caminho do socket de controle passa de ${SOCK_MAX} bytes (limite do sistema para sockets Unix): ${direct}. ` +
        'Use um ZAGENT_HOME (ou TMPDIR) com caminho mais curto.',
    );
  }
  secureDir(dir);
  return short;
}

/** Abre o socket de controle em <runDir>/hub-<hubId>.sock (0600), ou numa pasta curta se o caminho for longo. */
export async function startControl(hub: Hub, runDir: string): Promise<ControlServer> {
  secureDir(runDir);
  const path = controlSocketPath(runDir, hub.hubId);
  rmSync(path, { force: true });
  const tokens: Record<Scope, string> = { full: randomBytes(24).toString('hex'), main: randomBytes(24).toString('hex') };
  const server: Server = createServer((s) => serve(hub, s, tokens));
  await new Promise<void>((res, rej) => {
    server.once('error', rej);
    server.listen(path, () => res());
  });
  chmodSync(path, 0o600);
  return {
    path,
    token: tokens.full,
    mainToken: tokens.main,
    close: () => {
      server.close();
      rmSync(path, { force: true });
    },
  };
}
