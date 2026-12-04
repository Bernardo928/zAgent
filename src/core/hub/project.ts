// Um projeto aberto no hub: orquestrador, histórico, token MCP do agente principal e as operações de git.
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { basename, join, relative, isAbsolute } from 'node:path';
import type { AgentBackend, AgentRef, ExecutionTarget, GuardHook, Workspace } from '../backends/types';
import type { McpOptions, McpProject } from '../mcp/server';
import { repoRoot } from '../orchestrator/git';
import { Orchestrator } from '../orchestrator/orchestrator';
import { agentDiff, cleanApply, cleanPlan, mergeInto, mergePreview, removeWork } from '../orchestrator/review';
import { ProjectStore, type AgentRecord } from '../store/projectStore';
import { isActive, type AgentEvent, type AgentSnapshot, type Settings } from '../types';
import type { CleanPlan, CleanResult, DiffResult, MergePreview, MergeResult } from './api';

export interface ProjectDeps {
  hubId: string;
  /** Pasta (0700) dos arquivos com token dos agentes. */
  runDir: string;
  settings: () => Settings;
  emit: (ev: AgentEvent) => void;
  gate: { tryAcquire(): boolean; release(): void };
  backend?: (id: string) => AgentBackend;
  target?: ExecutionTarget;
  guardHook?: (agent: AgentRef, ws: Workspace | null) => GuardHook | undefined;
  mcp?: Pick<McpOptions, 'agentTools' | 'log'>;
}

/** Card do histórico só volta se a pasta dele é o projeto ou fica dentro de <projeto>/.zagent/. */
function trusted(root: string, rec: AgentRecord): boolean {
  const s = rec.snap;
  if (s.backend !== 'claude' && s.backend !== 'opencode') return false;
  if (s.branch !== undefined && !s.branch.startsWith('zagent/')) return false;
  if (rec.baseRef !== undefined && !/^[0-9a-f]{7,64}$/i.test(rec.baseRef)) return false;
  if (typeof s.cwd !== 'string') return false;
  if (s.cwd === root) return !s.isolated;
  const rel = relative(join(root, '.zagent'), s.cwd);
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}

export class Project {
  readonly id: string;
  readonly name: string;
  readonly orch: Orchestrator;
  readonly store: ProjectStore;
  /** Token do agente principal deste projeto (rota /p/<id>/mcp). */
  readonly token = randomBytes(24).toString('hex');
  readonly mcp: McpProject;

  private constructor(readonly root: string, deps: ProjectDeps) {
    this.store = new ProjectStore(root, deps.hubId);
    this.id = this.store.projectId;
    this.name = basename(root) || root;
    this.orch = new Orchestrator(deps.settings, deps.emit, deps.runDir, {
      backend: deps.backend,
      target: deps.target,
      guardHook: deps.guardHook,
      store: this.store,
      gate: deps.gate,
    });
    const recs = this.store.loadAgents().filter((r) => trusted(root, r));
    this.orch.restore(recs.map((r) => ({ ...r, feed: this.store.loadFeed(r.snap.id) })), this.store.loadBoard());
    this.mcp = { orch: this.orch, token: this.token, opts: { ...deps.mcp, projectId: this.id } };
  }

  /** Raiz do repositório (ou a própria pasta, fora do git), pelo caminho real. */
  static async rootOf(path: string): Promise<string> {
    const real = realpathSync(path);
    return (await repoRoot(real)) ?? real;
  }

  static async open(path: string, deps: ProjectDeps): Promise<Project> {
    return new Project(await Project.rootOf(path), deps);
  }

  get readOnly(): boolean {
    return this.store.readOnly;
  }

  /** Para os ativos (ficam "interrompidos"), espera um pouco eles saírem e grava tudo. */
  async close(): Promise<void> {
    this.orch.interruptAll();
    const ids = this.orch.list().map((a) => a.id);
    await this.orch.waitFor(ids, 4000).catch(() => {});
    this.orch.shutdown();
    this.store.close();
  }

  private branchOf(agentId: string): { snap: AgentSnapshot; branch: string; baseRef?: string } {
    const w = this.orch.workspaceOf(agentId);
    if (!w) throw new Error(`Agente "${agentId}" não existe.`);
    if (!w.snap.isolated || !w.snap.branch) throw new Error(`${w.snap.name} não tem branch própria.`);
    return { snap: w.snap, branch: w.snap.branch, baseRef: w.baseRef };
  }

  diff(agentId: string): Promise<DiffResult> {
    const { snap, branch, baseRef } = this.branchOf(agentId);
    if (!baseRef) throw new Error('Base do diff desconhecida.');
    return agentDiff(this.root, baseRef, branch, undefined, snap.cwd);
  }

  mergePreview(agentId: string): Promise<MergePreview> {
    const { snap, branch } = this.branchOf(agentId);
    return mergePreview(this.root, branch, snap.cwd);
  }

  merge(agentId: string): Promise<MergeResult> {
    const { snap, branch } = this.branchOf(agentId);
    if (isActive(snap.status)) return Promise.resolve({ ok: false, reason: 'o agente ainda está ativo' });
    return mergeInto(this.root, branch, `zagent: junta ${snap.name} (${branch})`);
  }

  /** Apaga worktree e branch do agente e tira o card. */
  async remove(agentId: string, force?: boolean): Promise<void> {
    const w = this.orch.workspaceOf(agentId);
    if (!w) throw new Error(`Agente "${agentId}" não existe.`);
    if (isActive(w.snap.status)) throw new Error('Pare o agente antes de apagá-lo.');
    if (w.snap.isolated && w.snap.branch) await removeWork(this.root, w.snap.branch, { force });
    this.orch.forget(w.snap.id);
  }

  private owners(): Map<string, { agentId: string; active: boolean }> {
    const m = new Map<string, { agentId: string; active: boolean }>();
    for (const a of this.orch.list()) if (a.branch) m.set(a.branch, { agentId: a.id, active: isActive(a.status) });
    return m;
  }

  cleanPlan(): Promise<CleanPlan> {
    return cleanPlan(this.root, this.owners());
  }

  /** Limpa e tira os cards (já terminados) cujas branches sumiram. Devolve também os ids tirados. */
  async clean(force?: boolean, ids?: string[]): Promise<CleanResult & { forgotten: string[] }> {
    const r = await cleanApply(this.root, await this.cleanPlan(), { force, ids });
    const forgotten: string[] = [];
    for (const a of this.orch.list()) {
      if (a.branch && r.removed.includes(a.branch) && !isActive(a.status)) {
        this.orch.forget(a.id);
        forgotten.push(a.id);
      }
    }
    return { ...r, forgotten };
  }
}
