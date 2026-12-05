// Partes comuns aos parsers: resumo das ferramentas, texto de blocos e o fim pela saída do processo.
import { short } from '../util/text';
import type { NEvent } from './types';

/** Uma linha legível para cada chamada de ferramenta. */
export function summarizeTool(name: string, input: Record<string, unknown> = {}): string {
  if (input.filePath && !input.file_path) input = { ...input, file_path: input.filePath };
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const file = (p: string) => p.split(/[\\/]/).slice(-2).join('/');
  switch (name) {
    case 'Bash':
      return short(s('command'), 140);
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return file(s('file_path') || s('notebook_path'));
    case 'Glob':
    case 'Grep':
      return short(s('pattern'), 100);
    case 'WebFetch':
      return short(s('url'), 100);
    case 'WebSearch':
      return short(s('query'), 100);
    case 'Task':
    case 'Agent':
      return short(s('description') || s('prompt'), 100);
    case 'TodoWrite':
      return 'atualizou a lista de tarefas';
    default:
      return short(JSON.stringify(input), 100);
  }
}

/** Texto de um conteúdo que pode ser string ou lista de blocos. */
export function contentText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b === 'object' && 'text' in b ? String(b.text) : '')).join('\n');
  return '';
}

/** Uma linha JSON da CLI, ou null se não for JSON. */
export function parseJson(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** Fim sem evento final da CLI: sucesso se saiu com 0; o resumo é o fim do stderr ou o código de saída. */
export function exitFinal(code: number | null, stderrTail: string): NEvent {
  const err = stderrTail.trim();
  return { t: 'final', ok: code === 0, text: err ? short(err, 600) : `O processo saiu com código ${code}.` };
}
