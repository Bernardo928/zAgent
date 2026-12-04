// Liga a guarda de comandos ao hub: um GuardService por hub (política e prazo das configurações,
// revisor se o Claude estiver instalado, auditoria em <projeto>/.zagent/state/guard.jsonl), a ferramenta
// MCP `aprovar` na rota de cada agente e o hook de cada worker.
import { join } from 'node:path';
import { backend as registry } from '../backends/registry';
import type { AgentBackend } from '../backends/types';
import { guardHookFor } from '../guard/hookConfig';
import { registerGuardTool } from '../guard/mcpTool';
import { createReviewer, type Reviewer } from '../guard/reviewer';
import { auditFile, GuardService } from '../guard/service';
import type { ZSettings } from '../settings/schema';
import type { Hub, HubOptions } from './hub';

export interface HubGuard {
  service: GuardService;
  /** Para o `new Hub(...)`. */
  options: Pick<HubOptions, 'agentTools' | 'guardHook' | 'approvals'>;
}

/**
 * Cria a guarda de um hub. `hub()` é lido na hora de cada decisão (o hub é criado depois, com estas opções).
 * `reviewer`: undefined = Claude Code se instalado; null = sem revisor.
 */
export function createHubGuard(
  hub: () => Hub,
  initial: ZSettings,
  o: { reviewer?: Reviewer | null; backend?: (id: string) => AgentBackend; script?: string } = {},
): HubGuard {
  // Política: a atual do hub. Prazo e revisor: os da abertura (valem até reabrir o zAgent).
  const settings = () => hub()?.settings ?? initial;
  const claude = (o.backend ?? registry)('claude');
  const g = initial.guard;
  const reviewer = o.reviewer !== undefined ? o.reviewer : claude.resolve() ? createReviewer({ backend: claude, model: g.reviewer.model, timeoutMs: g.reviewer.timeoutSec * 1000 }) : null;
  const service = new GuardService({
    policy: () => settings().guard.policy,
    approvalTimeoutSec: g.approvalTimeoutSec,
    reviewer,
    audit: (e) => {
      const root = hub().projectPath(e.projectId);
      if (root) auditFile(join(root, '.zagent', 'state', 'guard.jsonl'))(e);
    },
  });
  return {
    service,
    options: {
      approvals: service,
      agentTools: (server, agent) => registerGuardTool(server, agent, service),
      guardHook: (_pid, _agent, ws) =>
        guardHookFor('worker', {
          policy: settings().guard.policy,
          agentRoot: ws?.cwd,
          isolated: !!ws?.isolated,
          approvalTimeoutSec: g.approvalTimeoutSec,
          script: o.script,
        }),
    },
  };
}
