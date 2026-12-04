// Ferramenta MCP `aprovar` do servidor de cada agente paralelo. O Claude Code a chama por
// `--permission-prompt-tool mcp__zagent__aprovar` (o `ask` do hook chega aqui) e o plugin do OpenCode
// a chama antes de cada comando. Reclassifica o comando: não confia em quem chamou.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { GuardService } from './service';

export interface GuardAgent {
  projectId: string;
  id: string;
  name: string;
  cwd: string;
  isolated: boolean;
}

/** Nome da ferramenta (no Claude: `mcp__zagent__aprovar`). */
export const GUARD_TOOL = 'aprovar';

const reply = (r: { behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(r) }],
});

/** Responde no formato do `--permission-prompt-tool`: `{behavior:"allow",updatedInput}` ou `{behavior:"deny",message}`. */
export async function answerPermission(
  service: GuardService,
  agent: GuardAgent,
  args: { tool_name: string; input: Record<string, unknown> },
): Promise<{ behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }> {
  if (args.tool_name !== 'Bash') return { behavior: 'deny', message: `zAgent: a ferramenta ${args.tool_name} não é liberada para agentes paralelos.` };
  const command = args.input?.command;
  if (typeof command !== 'string' || !command) return { behavior: 'deny', message: 'zAgent: comando vazio ou inválido.' };
  const realCwd = typeof args.input.cwd === 'string' && isAbsolute(args.input.cwd) ? args.input.cwd : undefined;
  // Bash só chega aqui quando o hook (ou o plugin) pediu: o nível não cai abaixo do que fez pedir.
  const r = await service.check({ projectId: agent.projectId, agentId: agent.id, agentName: agent.name, command, cwd: agent.cwd, isolated: agent.isolated, realCwd, asked: true });
  // updatedInput é o input original: quem aprovou viu exatamente este comando.
  return r.allow ? { behavior: 'allow', updatedInput: args.input } : { behavior: 'deny', message: r.message };
}

/** Liga a ferramenta `aprovar` no servidor MCP de um agente (forma de `McpOptions.agentTools`). */
export function registerGuardTool(server: McpServer, agent: GuardAgent, service: GuardService): void {
  server.registerTool(
    GUARD_TOOL,
    {
      title: 'Aprovação de comandos (zAgent)',
      description: 'Uso interno do zAgent: decide se um comando do agente pode rodar. Não chame diretamente.',
      inputSchema: {
        tool_name: z.string(),
        input: z.record(z.string(), z.unknown()),
        tool_use_id: z.string().optional(),
      },
    },
    async (args) => {
      try {
        return reply(await answerPermission(service, agent, args));
      } catch (e) {
        // Falha fechada.
        return reply({ behavior: 'deny', message: `zAgent: erro na guarda (${(e as Error).message}); recusado.` });
      }
    },
  );
}
