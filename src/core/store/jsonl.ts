// Arquivos JSONL do histórico: uma linha JSON por item, só acrescentando; compacta quando cresce demais.
import { appendFileSync, readFileSync } from 'node:fs';
import { writeAtomic } from './atomic';

/** Acrescenta itens (uma linha cada). */
export function appendJsonl(path: string, items: unknown[]): void {
  if (!items.length) return;
  appendFileSync(path, items.map((i) => JSON.stringify(i)).join('\n') + '\n', { mode: 0o600 });
}

/** Lê os itens. Linha quebrada (queda no meio de uma gravação) é ignorada. */
export function readJsonl<T>(path: string): T[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch { /* linha incompleta */ }
  }
  return out;
}

/** Reescreve (atômico) só com os últimos `keep` itens. */
export function compactJsonl(path: string, keep: number): number {
  const items = readJsonl<unknown>(path).slice(-keep);
  writeAtomic(path, items.length ? items.map((i) => JSON.stringify(i)).join('\n') + '\n' : '');
  return items.length;
}
