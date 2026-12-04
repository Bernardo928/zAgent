// Política da guarda: o que fazer com um comando, dado o nível dele. Pura.
import type { GuardMode, Level, Policy } from './types';

/**
 * - `pass`: libera (no hook: "sem decisão");
 * - `review`: pergunta ao revisor (só no agente paralelo);
 * - `queue`: decide você (fila do hub no paralelo; prompt nativo do Claude no principal).
 *
 * A recusa não sai daqui: vem do revisor (RECUSA), de você ou do prazo da fila.
 * Só o modo Terminal existe na v0.2: o catastrófico sempre vai para você, mesmo em `auto`.
 */
export type Action = 'pass' | 'review' | 'queue';

export function decide(level: Level, policy: Policy, mode: GuardMode): Action {
  if (level === 'safe') return 'pass';
  if (level === 'catastrophic') return 'queue';
  if (policy === 'auto') return 'pass';
  // O principal não tem revisor: a revisão vira o prompt nativo.
  if (policy === 'review' && mode === 'worker') return 'review';
  return 'queue';
}

export const POLICIES: readonly Policy[] = ['review', 'ask', 'auto'];
/** Valor desconhecido = `review` (o padrão mais fechado que não trava o agente). */
export const asPolicy = (v: unknown): Policy => (POLICIES.includes(v as Policy) ? (v as Policy) : 'review');
