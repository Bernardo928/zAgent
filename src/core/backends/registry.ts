// Agentes (CLIs) que o zAgent sabe rodar.
import { claude } from './claude';
import { opencode } from './opencode';
import type { AgentBackend } from './types';

export const BACKENDS: readonly AgentBackend[] = [claude, opencode];

export function backend(id: string): AgentBackend {
  const b = BACKENDS.find((x) => x.id === id);
  if (!b) throw new Error(`Agente desconhecido: ${id}.`);
  return b;
}
