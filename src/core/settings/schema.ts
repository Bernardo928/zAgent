// Configurações v2 do zAgent (~/.zagent/settings.json): o esquema, os padrões e a validação campo a campo.
import { z } from 'zod';

export const AGENT_IDS = ['claude', 'opencode'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

const agentId = z.enum(AGENT_IDS);
/** Nome de modelo como a CLI aceita (alias ou id): sem espaços nem caracteres de shell. */
const model = z.string().max(120).regex(/^[A-Za-z0-9._:/@\[\]-]*$/);

export const SettingsSchema = z.object({
  version: z.literal(2),
  agents: z.object({
    /** Agentes que aparecem no menu e podem ser escolhidos. */
    enabled: z.array(agentId).min(1),
    defaultMain: agentId,
    /** Agente dos paralelos: um id ativo, ou 'same' (o mesmo do principal). */
    defaultWorker: z.union([agentId, z.literal('same')]),
    /** Modelos por agente; vazio = padrão da CLI. O revisor da integração usa o do worker. */
    models: z.partialRecord(agentId, z.object({ main: model.optional(), worker: model.optional() }).strict()),
  }),
  guard: z.object({
    policy: z.enum(['review', 'ask', 'auto']),
    /** Revisor de comandos perigosos. */
    reviewer: z.object({ agent: agentId, model: model, timeoutSec: z.number().int().min(5).max(600) }),
    /** Prazo para você responder a uma aprovação: 1 a 60 min. */
    approvalTimeoutSec: z.number().int().min(60).max(3600),
  }),
  workers: z.object({
    commands: z.enum(['none', 'guarded']),
    /** Soma de todos os projetos abertos: 1 a 12. */
    maxConcurrent: z.number().int().min(1).max(12),
    isolate: z.boolean(),
    /**
     * Onde os paralelos rodam: no terminal (processo seu) ou num container sem acesso ao que é seu
     * (docs/plano-container.md). Container precisa de Docker/Podman; sem eles o agente não roda.
     */
    target: z.enum(['terminal', 'container']),
    /** Imagem do modo Container (sandbox/Dockerfile). */
    image: z.string().min(1).max(200).regex(/^[a-z0-9][a-z0-9._/:@-]*$/),
    /**
     * Rede do modo Container. open: com internet (padrão). api: rede interna sem saída; só a API do modelo
     * (api.anthropic.com, as *_BASE_URL e allowHosts) pelo proxy do zAgent. Só no Docker Engine do Linux.
     */
    network: z.enum(['open', 'api']),
    /** Hosts extras liberados na rede api: "host" (porta 443) ou "host:porta". Sem curingas. */
    allowHosts: z.array(z.string().max(253).regex(/^[a-z0-9.-]+(:\d{1,5})?$/i)).max(20),
  }),
  ui: z.object({
    theme: z.string().max(40).regex(/^[a-z0-9-]+$/),
    intro: z.boolean(),
    layout: z.enum(['auto', 'wide', 'narrow']),
    terminalPane: z.boolean(),
  }),
  projects: z.object({ recent: z.array(z.string().max(4096)).max(20) }),
});

export type ZSettings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: ZSettings = {
  version: 2,
  agents: { enabled: ['claude', 'opencode'], defaultMain: 'claude', defaultWorker: 'same', models: {} },
  guard: { policy: 'review', reviewer: { agent: 'claude', model: 'haiku', timeoutSec: 60 }, approvalTimeoutSec: 600 },
  workers: { commands: 'guarded', maxConcurrent: 4, isolate: true, target: 'terminal', image: 'zagent-sandbox', network: 'open', allowHosts: [] },
  ui: { theme: 'portal', intro: true, layout: 'auto', terminalPane: true },
  projects: { recent: [] },
};

const clone = <T>(v: T): T => structuredClone(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function at(obj: unknown, path: PropertyKey[]): unknown {
  let cur = obj;
  for (const k of path) cur = isObj(cur) || Array.isArray(cur) ? (cur as Record<PropertyKey, unknown>)[k] : undefined;
  return cur;
}

/**
 * Valida as configurações. Um campo inválido volta ao padrão (ou sai, se não tem padrão) e vira um aviso;
 * o resto do arquivo é mantido.
 */
export function validateSettings(raw: unknown): { settings: ZSettings; warnings: string[] } {
  const warnings: string[] = [];
  const data: Record<string, unknown> = isObj(raw) ? clone(raw) : {};
  if (!isObj(raw)) warnings.push('configurações ilegíveis: usando o padrão');
  data.version = 2;
  for (let round = 0; round < 50; round++) {
    const r = SettingsSchema.safeParse(data);
    if (r.success) {
      const s = r.data;
      // 'same' ou um agente ativo; o principal também precisa estar ativo.
      if (!s.agents.enabled.includes(s.agents.defaultMain)) {
        warnings.push(`agents.defaultMain: "${s.agents.defaultMain}" não está ativo; usando "${s.agents.enabled[0]}"`);
        s.agents.defaultMain = s.agents.enabled[0];
      }
      if (s.agents.defaultWorker !== 'same' && !s.agents.enabled.includes(s.agents.defaultWorker)) {
        warnings.push(`agents.defaultWorker: "${s.agents.defaultWorker}" não está ativo; usando "same"`);
        s.agents.defaultWorker = 'same';
      }
      return { settings: s, warnings };
    }
    const issue = r.error.issues[0];
    // Sobe até o primeiro caminho que tem padrão (ou até a chave que pode sair).
    let path = issue.path.slice();
    let fallback = at(DEFAULT_SETTINGS, path);
    while (fallback === undefined && path.length > 1 && !isObj(at(data, path.slice(0, -1)))) {
      path = path.slice(0, -1);
      fallback = at(DEFAULT_SETTINGS, path);
    }
    const parent = path.length > 1 ? at(data, path.slice(0, -1)) : data;
    const key = path[path.length - 1];
    const name = path.map(String).join('.') || '(raiz)';
    if (!path.length) {
      warnings.push('configurações inválidas: usando o padrão');
      return { settings: clone(DEFAULT_SETTINGS), warnings };
    }
    if (fallback === undefined && isObj(parent)) {
      delete parent[key as string];
      warnings.push(`${name}: valor inválido removido`);
    } else if (isObj(parent) || Array.isArray(parent)) {
      // Campo que faltava (arquivo de uma versão anterior): só completa, sem aviso.
      if (at(data, path) !== undefined) warnings.push(`${name}: valor inválido; voltou ao padrão`);
      (parent as Record<PropertyKey, unknown>)[key] = clone(fallback);
    } else {
      // O pai nem é objeto: refaz o ramo de cima.
      const top = path[0] as string;
      data[top] = clone((DEFAULT_SETTINGS as Record<string, unknown>)[top]);
      warnings.push(`${top}: valor inválido; voltou ao padrão`);
    }
  }
  warnings.push('configurações inválidas: usando o padrão');
  return { settings: clone(DEFAULT_SETTINGS), warnings };
}
