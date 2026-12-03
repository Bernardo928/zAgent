// Texto curto para os cards e resumos.

/** Junta tudo numa linha e corta em `n` caracteres, com reticências. */
export function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}
