// HubApi: o que a TUI (monitor, abas, configurações) usa do hub. Tudo assíncrono: há uma implementação
// no próprio processo (LocalHubApi) e outra pelo socket de controle (RemoteHubApi), com o mesmo contrato.
import type { AgentId, ZSettings } from '../settings/schema';
import type { AgentSnapshot, BoardMessage, FeedItem, IntegrationResult } from '../types';

export interface ProjectView {
  id: string;
  /** Nome curto (a pasta). */
  name: string;
  path: string;
  /** Outro hub já tem o histórico deste projeto: aqui ele só é lido. */
  readOnly: boolean;
  agents: number;
  /** Preparando, na fila, esperando ou rodando. */
  active: number;
  /** Só os rodando (o `▸N` das abas e da tela de projetos). */
  running: number;
  /** Aprovações pendentes dos agentes deste projeto. */
  approvals: number;
}

/** Pedido de aprovação de um comando perigoso (a fila é da guarda). */
export interface ApprovalView {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  /** Comando como mostrar na tela (já filtrado). */
  shown: string;
  level: 'dangerous' | 'catastrophic';
  reasons: string[];
  /** Pasta onde o comando vai rodar (worktree do agente, ou o projeto quando sem isolamento). */
  cwd: string;
  isolated: boolean;
  reviewer?: { verdict: 'APROVA' | 'RECUSA' | 'DUVIDA'; motivo: string };
  createdAt: number;
  expiresAt: number;
}

/** Fonte das aprovações (fornecida pela guarda). */
export interface ApprovalSource {
  pending(): ApprovalView[];
  /** true = a aprovação existia e foi respondida. `reason` vai na mensagem de recusa ao agente. */
  answer(id: string, allow: boolean, reason?: string): boolean;
  /** Comandos que o revisor está analisando agora. */
  reviewing?(): ReviewingView[];
  /** Avisa quando a fila (ou o revisor) muda. Devolve a função que cancela. */
  onChange(cb: () => void): () => void;
}

/** Comando que o revisor está analisando (a TUI mostra "revisor analisando…"). */
export interface ReviewingView {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  shown: string;
  startedAt: number;
}

export interface DiffResult {
  /** Texto do diff (já filtrado), cortado em `limit` linhas. */
  text: string;
  lines: number;
  truncated: boolean;
  base: string;
  branch: string;
  /** Linhas a mais e a menos por arquivo (binário: -1 e -1). */
  files: FileStat[];
  /** Mudanças ainda sem commit no worktree do agente (`git status --porcelain`, já filtrado). */
  uncommitted: string[];
}

export interface FileStat {
  path: string;
  add: number;
  del: number;
}

export interface MergePreview {
  /** Branch atual do projeto, que recebe o merge. */
  target: string;
  branch: string;
  commits: Array<{ hash: string; subject: string }>;
  files: string[];
  /** Linhas a mais e a menos por arquivo, na mesma ordem de `files`. */
  fileStats: FileStat[];
  /** Mudanças sem commit no worktree do agente: não entram no merge. */
  uncommitted: string[];
  /** Por que o merge não pode ser feito agora (mudança não commitada, HEAD solto, merge em andamento). */
  blocked?: string;
}

export type MergeResult =
  | { ok: true; target: string; branch: string; commit: string }
  | { ok: false; reason: string; conflicts?: string[] };

export interface CleanItem {
  /** Branch `zagent/*`. */
  branch: string;
  /** Pasta do worktree, se existir. */
  worktree?: string;
  /** Já está contida na branch atual do projeto. */
  merged: boolean;
  /** O worktree tem mudanças não commitadas. */
  dirty: boolean;
  /** Commits da branch que a branch atual do projeto ainda não tem. */
  commits: number;
  /** Arquivos com mudança sem commit no worktree. */
  uncommittedFiles: number;
  /** Agente ativo usa esta branch: nunca é apagada. */
  active: boolean;
  /** Agente (card) dono, se houver. */
  agentId?: string;
}

export interface CleanPlan {
  target: string;
  items: CleanItem[];
}

export interface CleanResult {
  removed: string[];
  kept: Array<{ branch: string; reason: string }>;
}

export interface AgentInfo {
  installed: boolean;
  version?: string;
  label: string;
}

export type HubEvent =
  | { t: 'agent'; projectId: string; agent: AgentSnapshot; feed: FeedItem[] }
  | { t: 'agent_removed'; projectId: string; agentId: string }
  | { t: 'board'; projectId: string; msg: BoardMessage }
  | { t: 'projects'; projects: ProjectView[] }
  | { t: 'approvals'; pending: ApprovalView[]; reviewing?: ReviewingView[] }
  | { t: 'settings'; settings: ZSettings; warnings: string[]; workerAgent?: AgentId }
  /** O hub vai fechar (última aba, ou erro). */
  | { t: 'closing' };

export interface HubApi {
  projects(): Promise<ProjectView[]>;
  /** Assina os eventos. Devolve a função que cancela. */
  subscribe(cb: (ev: HubEvent) => void): () => void;

  /** Cards do projeto (os arquivados ficam de fora, a menos que `archived`). */
  agents(projectId: string, opts?: { archived?: boolean }): Promise<AgentSnapshot[]>;
  /** Últimos itens do feed de um agente. */
  feed(projectId: string, agentId: string, last?: number): Promise<FeedItem[]>;
  board(projectId: string): Promise<BoardMessage[]>;

  spawn(projectId: string, req: { name: string; task: string }): Promise<AgentSnapshot>;
  stop(projectId: string, agentId: string): Promise<AgentSnapshot>;
  /** Nova mensagem para um agente que terminou (mesma sessão). */
  continueAgent(projectId: string, agentId: string, message: string): Promise<AgentSnapshot>;
  /** Retoma um agente interrompido pela sessão do backend. */
  resume(projectId: string, agentId: string, message?: string): Promise<AgentSnapshot>;
  /** Junta as branches dos concluídos numa branch nova de integração (e abre o revisor, com `verify`). */
  integrate(projectId: string, opts?: { verify?: boolean; instructions?: string }): Promise<IntegrationResult>;
  /** Só esconde o card: worktree e branch ficam (quem apaga é a limpeza). */
  archive(projectId: string, agentId: string): Promise<void>;

  diff(projectId: string, agentId: string): Promise<DiffResult>;
  mergePreview(projectId: string, agentId: string): Promise<MergePreview>;
  merge(projectId: string, agentId: string): Promise<MergeResult>;
  /** Apaga worktree e branch do agente. Branch não juntada exige `force`. */
  remove(projectId: string, agentId: string, opts?: { force?: boolean }): Promise<void>;
  cleanPlan(projectId: string): Promise<CleanPlan>;
  /**
   * Apaga as juntadas; com `force`, também as não juntadas. Nunca as de agente ativo.
   * `ids`: só estas branches (os itens marcados na tela); o resto fica.
   */
  clean(projectId: string, opts?: { force?: boolean; ids?: string[] }): Promise<CleanResult>;

  approvals(): Promise<ApprovalView[]>;
  /** Comandos que o revisor está analisando agora. */
  reviewing(): Promise<ReviewingView[]>;
  /** `reason` (opcional) vai na mensagem de recusa ao agente. */
  answerApproval(id: string, allow: boolean, reason?: string): Promise<boolean>;
  /** Cada CLI de agente: instalada ou não, e a versão. */
  agentsInfo(): Promise<Record<AgentId, AgentInfo>>;

  openProject(path: string): Promise<ProjectView>;
  /** Para os agentes do projeto (ficam "interrompidos") e fecha a aba dele. */
  closeProject(projectId: string): Promise<void>;

  /** workerAgent: o agente dos paralelos nesta sessão (vale --agent/--workers, além das configurações). */
  getSettings(): Promise<{ settings: ZSettings; warnings: string[]; workerAgent?: AgentId }>;
  saveSettings(settings: ZSettings): Promise<{ settings: ZSettings; warnings: string[] }>;
}
