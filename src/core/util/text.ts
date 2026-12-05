// Texto curto para os cards e resumos.
import { sanitize } from './sanitize';

/** Junta tudo numa linha e corta em `n` caracteres, com reticências. */
export function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/**
 * Ponto único do texto vindo de um agente antes da tela: tira sequências de escape (CSI, OSC, DCS…),
 * controles (tab vira espaço) e os caracteres bidi que reordenam o texto; \r solto vira quebra de linha. O filtro em si
 * é o sanitize() (src/core/util/sanitize.ts).
 */
export function cleanForTerminal(s: string): string {
  return sanitize(s);
}
