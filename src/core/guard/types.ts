// Tipos da guarda em uso: política, veredito do revisor, fila de aprovações e auditoria.
import type { Level } from './rules';

export type { Level } from './rules';

/** `review`: o revisor decide o perigoso; `ask`: você decide; `auto`: o perigoso passa. */
export type Policy = 'review' | 'ask' | 'auto';
/** `main`: agente principal (hook com prompt nativo); `worker`: agente paralelo (ferramenta `aprovar`). */
export type GuardMode = 'main' | 'worker';

export type ReviewVerdict = 'APROVA' | 'RECUSA' | 'DUVIDA';
export interface ReviewResult {
  verdict: ReviewVerdict;
  motivo: string;
}

/** Uma aprovação esperando você (o que o HubApi mostra). */
export interface ApprovalView {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  /** Comando com os caracteres invisíveis expostos (showCommand). */
  shown: string;
  level: 'dangerous' | 'catastrophic';
  reasons: string[];
  /** Pasta onde o comando vai rodar (worktree do agente, ou o projeto quando sem isolamento). */
  cwd: string;
  isolated: boolean;
  reviewer?: { verdict: ReviewVerdict; motivo: string };
  createdAt: number;
  expiresAt: number;
}

/** A fonte de aprovações que o hub consome. */
export interface ApprovalSource {
  pending(): ApprovalView[];
  /** false = id não existe mais (já respondido ou expirou). `reason` vai na recusa ao agente. */
  answer(id: string, allow: boolean, reason?: string): boolean;
  /** Comandos que o revisor está analisando agora (antes de irem, ou não, para a fila). */
  reviewing?(): ReviewingView[];
  /** Avisa quando a fila (ou o revisor) muda. Devolve a função que cancela o aviso. */
  onChange(cb: () => void): () => void;
}

/** Um comando nas mãos do revisor. */
export interface ReviewingView {
  id: string;
  projectId: string;
  agentId: string;
  agentName: string;
  shown: string;
  startedAt: number;
}

/** Uma linha do guard.jsonl. */
export interface AuditEntry {
  /** ISO 8601. */
  at: string;
  projectId: string;
  agent: string;
  shown: string;
  level: Level;
  reason?: string;
  decision: 'allow' | 'deny';
  by: 'politica' | 'revisor' | 'usuario' | 'prazo';
}
