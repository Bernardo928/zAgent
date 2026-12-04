// Texto curto para os cards e resumos.

/** Junta tudo numa linha e corta em `n` caracteres, com reticências. */
export function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/**
 * Tira do texto vindo de um agente o que mexeria no terminal de quem lê: sequências de escape
 * (CSI, OSC…), caracteres de controle (menos quebra de linha e tab) e os de direção do texto (bidi),
 * que disfarçam o que aparece na tela.
 */
export function cleanForTerminal(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '') // OSC (título, área de transferência, links)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI (cor, cursor, limpar tela)
    .replace(/\x1b[ -/]*[0-~]?/g, '') // outros ESC
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '') // controles C0 e C1
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ''); // bidi
}
