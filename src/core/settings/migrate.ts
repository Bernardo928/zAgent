// Migração das configurações v1 (sem `version`) para a v2.
import { DEFAULT_SETTINGS, type AgentId, type ZSettings } from './schema';

const isAgent = (v: unknown): v is AgentId => v === 'claude' || v === 'opencode';

/** Converte o v1 para um objeto v2 (ainda não validado: quem valida é o validateSettings). */
export function migrateV1(v1: Record<string, unknown>): Record<string, unknown> {
  const s: ZSettings = structuredClone(DEFAULT_SETTINGS);
  if (isAgent(v1.mainAgent)) s.agents.defaultMain = v1.mainAgent;
  if (isAgent(v1.workerAgent)) s.agents.defaultWorker = v1.workerAgent;
  if (typeof v1.workerModel === 'string' && v1.workerModel) {
    const id = s.agents.defaultWorker === 'same' ? s.agents.defaultMain : s.agents.defaultWorker;
    s.agents.models[id] = { worker: v1.workerModel };
  }
  if (v1.workerPermission === 'safe') s.workers.commands = 'none';
  else if (v1.workerPermission === 'standard') s.guard.policy = 'review';
  else if (v1.workerPermission === 'full') s.guard.policy = 'auto';
  // Valores inválidos aqui voltam ao padrão na validação, com aviso.
  const workers: Record<string, unknown> = { ...s.workers };
  if (v1.maxConcurrent !== undefined) workers.maxConcurrent = v1.maxConcurrent;
  if (v1.isolate !== undefined) workers.isolate = v1.isolate;
  // `workspace` sai: a pasta vem do --cwd ou da pasta atual.
  return { ...s, workers };
}
