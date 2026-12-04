// HubApi: o que a TUI (monitor, abas, configurações) usa do hub. Tudo assíncrono: há uma implementação
// no próprio processo (LocalHubApi) e outra pelo socket de controle (RemoteHubApi), com o mesmo contrato.
import type { ZSettings } from '../settings/schema';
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
  reviewer?: { verdict: 'APROVA' | 'RECUSA' | 'DUVIDA'; motivo: string };
  createdAt: number;
  expiresAt: number;
}

/** Fonte das aprovações (fornecida pela guarda). */
export interface ApprovalSource {
  pending(): ApprovalView[];
  /** true = a aprovação existia e foi respondida. */
  answer(id: string, allow: boolean): boolean;
  /** Avisa quando a fila muda. Devolve a função que cancela. */
  onChange(cb: () => void): () => void;
}

export interface DiffResult {
  /** Texto do diff (já filtrado), cortado em `limit` linhas. */
  text: string;
  lines: number;
  truncated: boolean;
  base: string;
  branch: string;
}

export interface MergePreview {
  /** Branch atual do projeto, que recebe o merge. */
  target: string;
  branch: string;
  commits: Array<{ hash: string; subject: string }>;
  files: string[];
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

export type HubEvent =
  | { t: 'agent'; projectId: string; agent: AgentSnapshot; feed: FeedItem[] }
  | { t: 'agent_removed'; projectId: string; agentId: string }
  | { t: 'board'; projectId: string; msg: BoardMessage }
  | { t: 'projects'; projects: ProjectView[] }
  | { t: 'approvals'; pending: ApprovalView[] }
  | { t: 'settings'; settings: ZSettings; warnings: string[] }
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
  /** Apaga as juntadas; com `force`, também as não juntadas. Nunca as de agente ativo. */
  clean(projectId: string, opts?: { force?: boolean }): Promise<CleanResult>;

  approvals(): Promise<ApprovalView[]>;
  answerApproval(id: string, allow: boolean): Promise<boolean>;

  openProject(path: string): Promise<ProjectView>;
  /** Para os agentes do projeto (ficam "interrompidos") e fecha a aba dele. */
  closeProject(projectId: string): Promise<void>;

  getSettings(): Promise<{ settings: ZSettings; warnings: string[] }>;
  saveSettings(settings: ZSettings): Promise<{ settings: ZSettings; warnings: string[] }>;
}
