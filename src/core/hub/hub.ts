// Hub: um processo por sessão do zAgent que hospeda N projetos (cada um com orquestrador, histórico e
// rota MCP /p/<id>/mcp com token próprio), o limite global de agentes e a fila de aprovações.
// Implementa o HubApi no próprio processo; o socket de controle (control.ts) o expõe aos clientes.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AgentBackend, AgentRef, ExecutionTarget, GuardHook, McpEndpoint, Workspace } from '../backends/types';
import { ContainerTarget } from '../exec/container';
import { startMcpHost, type McpHost, type McpOptions } from '../mcp/server';
import { loadSettings, saveSettings, zagentHome } from '../settings/store';
import { AGENT_IDS, type AgentId, type ZSettings } from '../settings/schema';
import { backend as registry } from '../backends/registry';
import { isActive, type AgentSnapshot, type BoardMessage, type FeedItem, type IntegrationResult, type Settings, type WorkerPermission } from '../types';
import { secureDir } from '../util/secret';
import type { AgentInfo, ApprovalSource, ApprovalView, CleanPlan, CleanResult, DiffResult, HubApi, HubEvent, MergePreview, MergeResult, ProjectView, ReviewingView } from './api';
import { Project } from './project';

/** Flags da linha de comando: têm prioridade sobre as configurações gravadas. */
export interface HubOverrides {
  mainAgent?: AgentId;
  workers?: AgentId;
  model?: string;
  permission?: WorkerPermission;
  maxConcurrent?: number;
  isolate?: boolean;
}

export interface HubOptions {
  /** Pasta do usuário (~/.zagent). */
  home?: string;
  overrides?: HubOverrides;
  approvals?: ApprovalSource;
  backend?: (id: string) => AgentBackend;
  target?: ExecutionTarget;
  /** Guarda: hook de comandos de cada agente (modo guardado). */
  guardHook?: (projectId: string, agent: AgentRef, ws: Workspace | null) => GuardHook | undefined;
  agentTools?: McpOptions['agentTools'];
  log?: (msg: string) => void;
  /** Um projeto novo foi aberto (a aba dele aparece). */
  onProjectOpened?: (project: ProjectView) => void | Promise<void>;
  /** Um projeto foi fechado (a aba dele some). */
  onProjectClosed?: (projectId: string) => void;
  /** Não sobrou nenhum projeto: a sessão acaba. */
  onEmpty?: () => void;
}

export class Hub implements HubApi {
  readonly hubId = randomBytes(6).toString('hex');
  readonly home: string;
  readonly runDir: string;
  private projectsById = new Map<string, Project>();
  private listeners = new Set<(ev: HubEvent) => void>();
  private cfg: { settings: ZSettings; warnings: string[] };
  private mcpHost?: McpHost;
  /** Alvo dos paralelos escolhido na abertura (workers.target): vale até reabrir o zAgent. */
  private target?: ExecutionTarget;
  private running = 0;
  private rr = 0;
  private offApprovals?: () => void;
  private closed = false;

  constructor(private opts: HubOptions = {}) {
    this.home = opts.home ?? zagentHome();
    this.runDir = join(this.home, 'run');
    this.cfg = loadSettings(this.home);
  }

  async start(): Promise<void> {
    secureDir(this.home);
    secureDir(this.runDir);
    const log = this.opts.log ?? ((m: string) => process.stderr.write(m + '\n'));
    this.mcpHost = await startMcpHost((id) => (id ? this.projectsById.get(id)?.mcp : undefined), log);
    const w = this.cfg.settings.workers;
    if (this.opts.target) this.target = this.opts.target;
    else if (w.target === 'container') {
      const host = this.mcpHost;
      // Sem Docker o agente falha com o motivo no card; nunca volta sozinho para o modo Terminal.
      this.target = new ContainerTarget({
        base: join(this.home, 'containers'),
        image: w.image,
        mcp: { port: () => host.port, listen: (h) => host.listen(h) },
        // Lidas a cada agente: mudar nas configurações vale para o próximo.
        network: () => this.cfg.settings.workers.network,
        allowHosts: () => this.cfg.settings.workers.allowHosts,
        log,
      });
    }
    this.offApprovals = this.opts.approvals?.onChange(() => {
      this.emit({ t: 'approvals', pending: this.opts.approvals!.pending(), reviewing: this.opts.approvals!.reviewing?.() ?? [] });
      this.emitProjects();
    });
  }

  // ---------------------------------------------------------------- configurações efetivas

  get mainAgent(): AgentId {
    return this.opts.overrides?.mainAgent ?? this.cfg.settings.agents.defaultMain;
  }

  private workerAgent(): AgentId {
    const o = this.opts.overrides;
    if (o?.workers) return o.workers;
    const w = this.cfg.settings.agents.defaultWorker;
    return w === 'same' ? this.mainAgent : w;
  }

  /** Limite global (soma de todos os projetos). */
  get maxConcurrent(): number {
    return this.opts.overrides?.maxConcurrent ?? this.cfg.settings.workers.maxConcurrent;
  }

  /** Configurações no formato do orquestrador, para um projeto. */
  runtimeSettings(root: string): Settings {
    const s = this.cfg.settings;
    const o = this.opts.overrides ?? {};
    const worker = this.workerAgent();
    return {
      workspace: root,
      // Nunca 'full' (bypass): na CLI, --permission full é guardado com a política auto.
      workerPermission: o.permission === 'safe' || (!o.permission && s.workers.commands === 'none') ? 'safe' : 'standard',
      workerModel: o.model ?? s.agents.models[worker]?.worker ?? '',
      // O limite de verdade é o global (gate); por projeto não há outro.
      maxConcurrent: 12,
      isolate: o.isolate ?? s.workers.isolate,
      workerAgent: worker,
    };
  }

  private gate = {
    tryAcquire: (): boolean => {
      if (this.running >= this.maxConcurrent) return false;
      this.running++;
      return true;
    },
    release: (): void => {
      this.running = Math.max(0, this.running - 1);
      // Rodízio: a vaga livre vai primeiro para o projeto seguinte ao da última vez.
      setImmediate(() => this.kickAll());
    },
  };

  private kickAll(): void {
    const list = [...this.projectsById.values()];
    if (!list.length) return;
    const start = this.rr++ % list.length;
    for (let i = 0; i < list.length; i++) list[(start + i) % list.length].orch.kick();
  }

  // ---------------------------------------------------------------- eventos

  subscribe(cb: (ev: HubEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(ev: HubEvent): void {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch { /* um cliente com erro não derruba o hub */ }
    }
  }

  private emitProjects(): void {
    void this.projects().then((projects) => this.emit({ t: 'projects', projects }));
  }

  // ---------------------------------------------------------------- projetos

  private view(p: Project): ProjectView {
    const agents = p.orch.list().filter((a) => !a.archived);
    return {
      id: p.id,
      name: p.name,
      path: p.root,
      readOnly: p.readOnly,
      agents: agents.length,
      active: agents.filter((a) => isActive(a.status)).length,
      running: agents.filter((a) => a.status === 'running').length,
      approvals: (this.opts.approvals?.pending() ?? []).filter((x) => x.projectId === p.id).length,
    };
  }

  async projects(): Promise<ProjectView[]> {
    return [...this.projectsById.values()].map((p) => this.view(p));
  }

  private project(id: string): Project {
    const p = this.projectsById.get(id);
    if (!p) throw new Error(`Projeto "${id}" não está aberto.`);
    return p;
  }

  async openProject(path: string): Promise<ProjectView> {
    if (this.closed) throw new Error('O zAgent está fechando.');
    const root = await Project.rootOf(path);
    const same = [...this.projectsById.values()].find((p) => p.root === root);
    if (same) return this.view(same);
    let id = '';
    const p = await Project.open(root, {
      hubId: this.hubId,
      runDir: this.runDir,
      settings: () => this.runtimeSettings(root),
      emit: (ev) => this.emit({ t: 'agent', projectId: id, agent: ev.agent, feed: ev.feed }),
      gate: this.gate,
      backend: this.opts.backend,
      target: this.target,
      guardHook: this.opts.guardHook && ((agent, ws) => this.opts.guardHook!(id, agent, ws)),
      mcp: { agentTools: this.opts.agentTools, log: this.opts.log },
    });
    id = p.id;
    if (this.projectsById.has(id)) {
      // Duas pastas com o mesmo histórico (cópia do .zagent): a segunda não abre.
      p.store.close();
      throw new Error(`O histórico de ${root} tem o mesmo id de um projeto já aberto.`);
    }
    p.orch.setMcpBase(`http://127.0.0.1:${this.mcpHost!.port}/p/${id}/mcp`);
    this.projectsById.set(id, p);
    const recent = [root, ...this.cfg.settings.projects.recent.filter((r) => r !== root)].slice(0, 20);
    if (!p.readOnly) {
      try {
        this.cfg = saveSettings({ ...this.cfg.settings, projects: { recent } }, this.home);
      } catch { /* sem gravar os recentes: segue */ }
    }
    await this.opts.onProjectOpened?.(this.view(p));
    this.emitProjects();
    return this.view(p);
  }

  async closeProject(projectId: string): Promise<void> {
    const p = this.project(projectId);
    // Aprovações pendentes do projeto: recusadas (o agente vai parar) e auditadas antes de o projeto sair
    // do hub (a auditoria acha a pasta pelo projectPath).
    await this.denyPending(projectId, 'o projeto foi fechado');
    this.projectsById.delete(projectId);
    await p.close();
    this.emitProjects();
    this.opts.onProjectClosed?.(projectId);
    if (!this.projectsById.size && !this.closed) this.opts.onEmpty?.();
  }

  /** Política efetiva da guarda: --permission (standard = review, full = auto) ou a das configurações. */
  get policy(): 'review' | 'ask' | 'auto' {
    const p = this.opts.overrides?.permission;
    return p === 'full' ? 'auto' : p === 'standard' ? 'review' : this.cfg.settings.guard.policy;
  }

  /** Configurações atuais (síncrono, para a guarda). */
  get settings(): ZSettings {
    return this.cfg.settings;
  }

  /** Pasta de um projeto aberto (undefined = não está aberto). */
  projectPath(projectId: string): string | undefined {
    return this.projectsById.get(projectId)?.root;
  }

  /** Endpoint MCP do agente principal de um projeto (rota /p/<id>/mcp, token do projeto). */
  mainEndpoint(projectId: string): McpEndpoint & { cwd: string } {
    const p = this.project(projectId);
    return {
      url: `http://127.0.0.1:${this.mcpHost!.port}/p/${p.id}/mcp`,
      headers: { Authorization: `Bearer ${p.token}` },
      cwd: p.root,
    };
  }

  private async denyPending(projectId: string | null, reason: string): Promise<void> {
    const src = this.opts.approvals;
    const mine = (src?.pending() ?? []).filter((a) => projectId === null || a.projectId === projectId);
    for (const a of mine) src!.answer(a.id, false, reason);
    // A auditoria roda na continuação de cada check(): deixa ela gravar antes de seguir.
    if (mine.length) await new Promise((r) => setImmediate(r));
  }

  /** Fecha tudo: os agentes ficam "interrompidos" no histórico de cada projeto. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.emit({ t: 'closing' });
    await this.denyPending(null, 'o zAgent foi fechado');
    await Promise.all([...this.projectsById.values()].map((p) => p.close()));
    this.projectsById.clear();
    this.offApprovals?.();
    (this.target as { close?: () => void } | undefined)?.close?.();
    this.mcpHost?.close();
  }

  // ---------------------------------------------------------------- agentes

  async agents(projectId: string, o?: { archived?: boolean }): Promise<AgentSnapshot[]> {
    return this.project(projectId).orch.list().filter((a) => o?.archived || !a.archived).map((a) => ({ ...a }));
  }

  async feed(projectId: string, agentId: string, last = 200): Promise<FeedItem[]> {
    return this.project(projectId).orch.feed(agentId).slice(-last);
  }

  async board(projectId: string): Promise<BoardMessage[]> {
    return this.project(projectId).orch.boardAll();
  }

  private writable(projectId: string): Project {
    const p = this.project(projectId);
    if (p.readOnly) throw new Error(`${p.name} está aberto em outro zAgent: aqui é só leitura.`);
    return p;
  }

  async spawn(projectId: string, req: { name: string; task: string }): Promise<AgentSnapshot> {
    return this.writable(projectId).orch.spawn({ ...req, origin: 'user' });
  }

  async stop(projectId: string, agentId: string): Promise<AgentSnapshot> {
    return { ...this.project(projectId).orch.stop(agentId) };
  }

  async continueAgent(projectId: string, agentId: string, message: string): Promise<AgentSnapshot> {
    return { ...this.writable(projectId).orch.continueAgent(agentId, message) };
  }

  async resume(projectId: string, agentId: string, message?: string): Promise<AgentSnapshot> {
    return { ...this.writable(projectId).orch.resume(agentId, message) };
  }

  integrate(projectId: string, o?: { verify?: boolean; instructions?: string }): Promise<IntegrationResult> {
    return this.writable(projectId).orch.integrate(o ?? {});
  }

  async archive(projectId: string, agentId: string): Promise<void> {
    this.writable(projectId).orch.archive(agentId);
    this.emitProjects();
  }

  // ---------------------------------------------------------------- git

  diff(projectId: string, agentId: string): Promise<DiffResult> {
    return this.project(projectId).diff(agentId);
  }

  mergePreview(projectId: string, agentId: string): Promise<MergePreview> {
    return this.project(projectId).mergePreview(agentId);
  }

  merge(projectId: string, agentId: string): Promise<MergeResult> {
    return this.writable(projectId).merge(agentId);
  }

  async remove(projectId: string, agentId: string, o?: { force?: boolean }): Promise<void> {
    await this.writable(projectId).remove(agentId, o?.force);
    this.emit({ t: 'agent_removed', projectId, agentId });
    this.emitProjects();
  }

  cleanPlan(projectId: string): Promise<CleanPlan> {
    return this.project(projectId).cleanPlan();
  }

  async clean(projectId: string, o?: { force?: boolean; ids?: string[] }): Promise<CleanResult> {
    const { forgotten, ...r } = await this.writable(projectId).clean(o?.force, o?.ids);
    for (const agentId of forgotten) this.emit({ t: 'agent_removed', projectId, agentId });
    if (forgotten.length) this.emitProjects();
    return r;
  }

  // ---------------------------------------------------------------- aprovações e configurações

  async approvals(): Promise<ApprovalView[]> {
    return this.opts.approvals?.pending() ?? [];
  }

  async answerApproval(id: string, allow: boolean, reason?: string): Promise<boolean> {
    return this.opts.approvals?.answer(id, allow, reason) ?? false;
  }

  async reviewing(): Promise<ReviewingView[]> {
    return this.opts.approvals?.reviewing?.() ?? [];
  }

  async agentsInfo(): Promise<Record<AgentId, AgentInfo>> {
    const of = this.opts.backend ?? registry;
    const out = {} as Record<AgentId, AgentInfo>;
    for (const id of AGENT_IDS) {
      const b = of(id);
      const r = b.resolve();
      out[id] = { installed: !!r, version: r?.version, label: b.label };
    }
    return out;
  }

  async getSettings(): Promise<{ settings: ZSettings; warnings: string[]; workerAgent: AgentId }> {
    return { ...structuredClone(this.cfg), workerAgent: this.workerAgent() };
  }

  async saveSettings(settings: ZSettings): Promise<{ settings: ZSettings; warnings: string[] }> {
    this.cfg = saveSettings(settings, this.home);
    this.emit({ t: 'settings', ...structuredClone(this.cfg), workerAgent: this.workerAgent() });
    this.kickAll(); // o limite pode ter subido
    return structuredClone(this.cfg);
  }
}
