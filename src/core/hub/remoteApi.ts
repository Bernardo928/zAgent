// Cliente do socket de controle do hub: o mesmo HubApi, por outro processo (monitores das abas, `zagent open`).
import { connect, type Socket } from 'node:net';
import type { McpEndpoint } from '../backends/types';
import type { AgentId, ZSettings } from '../settings/schema';
import type { AgentSnapshot, BoardMessage, FeedItem, IntegrationResult } from '../types';
import type { AgentInfo, ApprovalView, CleanPlan, CleanResult, DiffResult, HubApi, HubEvent, MergePreview, MergeResult, ProjectView, ReviewingView } from './api';
import { MAX_LINE, type Method } from './control';

export class RemoteHubApi implements HubApi {
  private seq = 0;
  private waiting = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();
  private listeners = new Set<(ev: HubEvent) => void>();
  private subscribed = false;
  private buf = '';

  private constructor(private sock: Socket) {
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl);
        this.buf = this.buf.slice(nl + 1);
        this.onLine(line);
      }
      if (this.buf.length > 64 * MAX_LINE) sock.destroy(new Error('resposta grande demais'));
    });
    const fail = () => {
      for (const w of this.waiting.values()) w.rej(new Error('o hub do zAgent fechou'));
      this.waiting.clear();
      if (this.subscribed) for (const l of this.listeners) l({ t: 'closing' });
    };
    sock.on('close', fail);
    sock.on('error', () => {});
  }

  /** Conecta e se autentica com o token (escopo total ou restrito). Token errado: rejeita. */
  static async connect(path: string, token: string): Promise<RemoteHubApi> {
    const api = await new Promise<RemoteHubApi>((res, rej) => {
      const s = connect(path);
      s.once('connect', () => res(new RemoteHubApi(s)));
      s.once('error', rej);
    });
    await api.call('auth' as Method, token);
    return api;
  }

  private onLine(line: string): void {
    let msg: { id?: number; ok?: boolean; r?: unknown; e?: string; ev?: HubEvent };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ev) {
      for (const l of this.listeners) l(msg.ev);
      return;
    }
    const w = this.waiting.get(msg.id ?? -1);
    if (!w) return;
    this.waiting.delete(msg.id!);
    if (msg.ok) w.res(msg.r);
    else w.rej(new Error(msg.e ?? 'erro no hub'));
  }

  call<T>(m: Method, ...a: unknown[]): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((res, rej) => {
      if (this.sock.destroyed) return rej(new Error('o hub do zAgent fechou'));
      this.waiting.set(id, { res: res as (v: unknown) => void, rej });
      this.sock.write(JSON.stringify({ id, m, a }) + '\n');
    });
  }

  close(): void {
    this.sock.end();
  }

  subscribe(cb: (ev: HubEvent) => void): () => void {
    this.listeners.add(cb);
    if (!this.subscribed) {
      this.subscribed = true;
      void this.call('subscribe').catch(() => {});
    }
    return () => this.listeners.delete(cb);
  }

  hubInfo = () => this.call<{ hubId: string; pid: number; mainAgent: AgentId; policy: 'review' | 'ask' | 'auto'; approvalTimeoutSec: number }>('hubInfo');
  mainEndpoint = (projectId: string) => this.call<McpEndpoint & { cwd: string }>('mainEndpoint', projectId);
  mainExited = (projectId: string) => this.call<boolean>('mainExited', projectId);

  projects = () => this.call<ProjectView[]>('projects');
  agents = (p: string, o?: { archived?: boolean }) => this.call<AgentSnapshot[]>('agents', ...(o ? [p, o] : [p]));
  feed = (p: string, a: string, last?: number) => this.call<FeedItem[]>('feed', ...(last ? [p, a, last] : [p, a]));
  board = (p: string) => this.call<BoardMessage[]>('board', p);
  spawn = (p: string, req: { name: string; task: string }) => this.call<AgentSnapshot>('spawn', p, req);
  stop = (p: string, a: string) => this.call<AgentSnapshot>('stop', p, a);
  continueAgent = (p: string, a: string, msg: string) => this.call<AgentSnapshot>('continueAgent', p, a, msg);
  resume = (p: string, a: string, msg?: string) => this.call<AgentSnapshot>('resume', ...(msg === undefined ? [p, a] : [p, a, msg]));
  integrate = (p: string, o?: { verify?: boolean; instructions?: string }) => this.call<IntegrationResult>('integrate', ...(o ? [p, o] : [p]));
  archive = (p: string, a: string) => this.call<void>('archive', p, a);
  diff = (p: string, a: string) => this.call<DiffResult>('diff', p, a);
  mergePreview = (p: string, a: string) => this.call<MergePreview>('mergePreview', p, a);
  merge = (p: string, a: string) => this.call<MergeResult>('merge', p, a);
  remove = (p: string, a: string, o?: { force?: boolean }) => this.call<void>('remove', ...(o ? [p, a, o] : [p, a]));
  cleanPlan = (p: string) => this.call<CleanPlan>('cleanPlan', p);
  clean = (p: string, o?: { force?: boolean; ids?: string[] }) => this.call<CleanResult>('clean', ...(o ? [p, o] : [p]));
  approvals = () => this.call<ApprovalView[]>('approvals');
  answerApproval = (id: string, allow: boolean, reason?: string) => this.call<boolean>('answerApproval', ...(reason === undefined ? [id, allow] : [id, allow, reason]));
  reviewing = () => this.call<ReviewingView[]>('reviewing');
  agentsInfo = () => this.call<Record<AgentId, AgentInfo>>('agentsInfo');
  openProject = (path: string) => this.call<ProjectView>('openProject', path);
  closeProject = (p: string) => this.call<void>('closeProject', p);
  getSettings = () => this.call<{ settings: ZSettings; warnings: string[]; workerAgent?: AgentId }>('getSettings');
  saveSettings = (s: ZSettings) => this.call<{ settings: ZSettings; warnings: string[] }>('saveSettings', s);
}
