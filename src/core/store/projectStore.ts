// Histórico de um projeto, em <projeto>/.zagent/state/ (0700):
//   meta.json            { schema, projectId }
//   lock                 { hubId, pid } — outro hub vivo com a trava = só leitura
//   agents/<id>.json     card + baseRef (sem tokens); atômico, agrupado a cada 500 ms
//   feeds/<id>.jsonl     feed já filtrado; compactado para os últimos 2000
//   board.jsonl          quadro de mensagens (até 1000)
//   integrations.jsonl   integrações feitas
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { isActive, type AgentSnapshot, type BoardMessage, type FeedItem, type IntegrationResult } from '../types';
import { killOrphan, type ProcRef } from '../util/orphan';
import { secureDir } from '../util/secret';
import { writeAtomic } from './atomic';
import { appendJsonl, compactJsonl, readJsonl } from './jsonl';
import { acquireLock, releaseLock } from './lock';

export const SCHEMA = 1;
export const FEED_KEEP = 2000;
export const BOARD_KEEP = 1000;
const FLUSH_MS = 500;

export interface AgentRecord {
  snap: AgentSnapshot;
  /** Commit de onde a branch saiu (base do diff). */
  baseRef?: string;
  /** Processo do agente enquanto roda (para recolher órfãos se o hub cair). */
  proc?: ProcRef;
}

const ID = /^[a-z0-9-]{1,64}$/;

export class ProjectStore {
  readonly dir: string;
  readonly projectId: string;
  /** Outro hub vivo tem a trava: nada é gravado. */
  readonly readOnly: boolean;
  private dirty = new Map<string, AgentRecord>();
  private feedBuf = new Map<string, FeedItem[]>();
  private feedLines = new Map<string, number>();
  private boardLines = 0;
  private timer?: NodeJS.Timeout;

  constructor(private projectRoot: string, private hubId: string) {
    this.dir = join(projectRoot, '.zagent', 'state');
    secureDir(join(projectRoot, '.zagent'));
    secureDir(this.dir);
    this.readOnly = !acquireLock(join(this.dir, 'lock'), hubId);
    const metaPath = join(this.dir, 'meta.json');
    let meta: { schema?: number; projectId?: string } = {};
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf8'));
    } catch { /* novo */ }
    this.projectId = typeof meta.projectId === 'string' && ID.test(meta.projectId) ? meta.projectId : randomBytes(4).toString('hex');
    if (!this.readOnly) {
      if (meta.projectId !== this.projectId || meta.schema !== SCHEMA) {
        writeAtomic(metaPath, JSON.stringify({ schema: SCHEMA, projectId: this.projectId }));
      }
      secureDir(join(this.dir, 'agents'));
      secureDir(join(this.dir, 'feeds'));
    }
  }

  /**
   * Cards gravados. Quem estava preparando, na fila, esperando ou rodando quando o hub caiu
   * vira "interrupted" (retomável pela sessão).
   */
  loadAgents(): AgentRecord[] {
    const dir = join(this.dir, 'agents');
    if (!existsSync(dir)) return [];
    const out: AgentRecord[] = [];
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json') || !ID.test(f.slice(0, -5))) continue;
      try {
        const rec = JSON.parse(readFileSync(join(dir, f), 'utf8')) as AgentRecord;
        if (!rec?.snap?.id || rec.snap.id !== f.slice(0, -5)) continue;
        // O repositório pode ter commitado .zagent/state: tudo aqui é não confiável até passar pelo filtro.
        if (!trustedRecord(this.projectRoot, rec)) continue;
        if (isActive(rec.snap.status)) {
          // O hub caiu com o agente rodando: o processo (grupo próprio) pode ter ficado órfão.
          if (!this.readOnly) killOrphan(rec.proc);
          rec.snap.status = 'interrupted';
          rec.snap.activity = 'Interrompido (o zAgent fechou); r retoma';
          rec.snap.endedAt ??= Date.now();
        }
        delete rec.proc;
        out.push(rec);
      } catch { /* arquivo ilegível: ignora */ }
    }
    return out.sort((a, b) => a.snap.createdAt - b.snap.createdAt);
  }

  loadFeed(agentId: string): FeedItem[] {
    if (!ID.test(agentId)) return [];
    const items = readJsonl<FeedItem>(join(this.dir, 'feeds', `${agentId}.jsonl`));
    this.feedLines.set(agentId, items.length);
    return items.slice(-FEED_KEEP);
  }

  loadBoard(): BoardMessage[] {
    const items = readJsonl<BoardMessage>(join(this.dir, 'board.jsonl'));
    this.boardLines = items.length;
    return items.slice(-BOARD_KEEP);
  }

  loadIntegrations(): IntegrationResult[] {
    return readJsonl<IntegrationResult>(join(this.dir, 'integrations.jsonl'));
  }

  /** Grava o card (agrupado: no máximo uma gravação a cada 500 ms). */
  saveAgent(rec: AgentRecord): void {
    if (this.readOnly || !ID.test(rec.snap.id)) return;
    this.dirty.set(rec.snap.id, { ...rec, snap: { ...rec.snap } });
    this.schedule();
  }

  appendFeed(agentId: string, items: FeedItem[]): void {
    if (this.readOnly || !items.length || !ID.test(agentId)) return;
    const buf = this.feedBuf.get(agentId) ?? [];
    buf.push(...items);
    this.feedBuf.set(agentId, buf);
    this.schedule();
  }

  appendBoard(msg: BoardMessage): void {
    if (this.readOnly) return;
    const path = join(this.dir, 'board.jsonl');
    appendJsonl(path, [msg]);
    if (++this.boardLines > BOARD_KEEP * 2) this.boardLines = compactJsonl(path, BOARD_KEEP);
  }

  appendIntegration(r: IntegrationResult): void {
    if (!this.readOnly) appendJsonl(join(this.dir, 'integrations.jsonl'), [r]);
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  /** Grava o que está pendente agora. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.readOnly) return;
    for (const [id, rec] of this.dirty) writeAtomic(join(this.dir, 'agents', `${id}.json`), JSON.stringify(rec));
    this.dirty.clear();
    for (const [id, items] of this.feedBuf) {
      const path = join(this.dir, 'feeds', `${id}.jsonl`);
      appendJsonl(path, items);
      const n = (this.feedLines.get(id) ?? 0) + items.length;
      this.feedLines.set(id, n > FEED_KEEP * 1.5 ? compactJsonl(path, FEED_KEEP) : n);
    }
    this.feedBuf.clear();
  }

  /** Grava o pendente e solta a trava. */
  close(): void {
    this.flush();
    if (!this.readOnly) releaseLock(join(this.dir, 'lock'), this.hubId);
  }
}

const SESSION = { claude: /^[0-9a-fA-F-]{8,64}$/, opencode: /^ses_[A-Za-z0-9]{6,64}$/ } as const;

/** Caminho real de `p` está dentro do caminho real de `base` (e não é o próprio `base`). */
function realInside(base: string, p: string): boolean {
  const rel = relative(realpathSync(base), realpathSync(p));
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Card do histórico só volta se a pasta dele existe, não é link e fica (pelo caminho real) no projeto
 * (sem isolamento) ou dentro de <projeto>/.zagent/. Uma sessão com formato estranho é descartada
 * (o card fica, sem retomada pela sessão). Pode ajustar `rec` (tira o sessionId inválido).
 */
export function trustedRecord(root: string, rec: AgentRecord): boolean {
  const s = rec.snap;
  if (s.backend !== 'claude' && s.backend !== 'opencode') return false;
  if (s.branch !== undefined && (typeof s.branch !== 'string' || !s.branch.startsWith('zagent/'))) return false;
  if (rec.baseRef !== undefined && !/^[0-9a-f]{7,64}$/i.test(String(rec.baseRef))) return false;
  if (typeof s.cwd !== 'string' || !isAbsolute(s.cwd)) return false;
  try {
    if (lstatSync(s.cwd).isSymbolicLink() || !lstatSync(s.cwd).isDirectory()) return false;
    if (s.cwd === root) {
      if (s.isolated || realpathSync(s.cwd) !== realpathSync(root)) return false;
    } else if (!realInside(join(root, '.zagent'), s.cwd)) return false;
  } catch {
    return false; // não existe (ou não dá para ler): não volta
  }
  if (s.sessionId !== undefined && (typeof s.sessionId !== 'string' || !SESSION[s.backend].test(s.sessionId))) delete s.sessionId;
  return true;
}

/**
 * Branches dos agentes segundo o histórico, sem abrir o projeto (usado pelo `zagent clean`).
 * Só contam como ativas se o hub dono da trava ainda está vivo.
 */
export function liveAgentBranches(projectRoot: string): Map<string, { agentId: string; active: boolean }> {
  const dir = join(projectRoot, '.zagent', 'state');
  const out = new Map<string, { agentId: string; active: boolean }>();
  let hubAlive = false;
  try {
    const { pid } = JSON.parse(readFileSync(join(dir, 'lock'), 'utf8'));
    process.kill(pid, 0);
    hubAlive = true;
  } catch (e) {
    hubAlive = (e as NodeJS.ErrnoException).code === 'EPERM';
  }
  if (!existsSync(join(dir, 'agents'))) return out;
  for (const f of readdirSync(join(dir, 'agents'))) {
    try {
      const { snap } = JSON.parse(readFileSync(join(dir, 'agents', f), 'utf8')) as AgentRecord;
      if (snap?.branch) out.set(snap.branch, { agentId: snap.id, active: hubAlive && isActive(snap.status) });
    } catch { /* ilegível */ }
  }
  return out;
}
