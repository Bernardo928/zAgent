// Guarda de comandos do OpenCode: o gancho `tool.execute.before` do plugin (src/entries/opencode-plugin.ts).
//
// Comando seguro (ou liberado pela política): passa. O resto vai para a ferramenta `aprovar` do MCP
// do agente (revisor ou fila do hub); recusa vira Error, que bloqueia a ferramenta. Qualquer falha
// ao falar com o zAgent também bloqueia. A ferramenta `task` (subagente) é sempre recusada.
//
// Ambiente (posto pelo backend do OpenCode): ZAGENT_GUARD_URL e ZAGENT_GUARD_AUTH (endpoint MCP só
// deste agente), mais os mesmos dados do hook do Claude (ZAGENT_GUARD_POLICY, _ROOT, _ISOLATED).
import { homedir } from 'node:os';
import { classify } from './classify';
import { HOOK_ENV } from './hookConfig';
import { asPolicy, decide } from './policy';

export const PLUGIN_ENV = { url: 'ZAGENT_GUARD_URL', auth: 'ZAGENT_GUARD_AUTH' } as const;

async function rpc(url: string, auth: string, id: number, method: string, params: object): Promise<any> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  // Resposta em JSON puro ou em SSE (linhas "data: {...}").
  const body = r.headers.get('content-type')?.includes('text/event-stream')
    ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop()
    : text;
  const msg = JSON.parse(body ?? '');
  if (msg.error) throw new Error(String(msg.error.message ?? 'erro MCP'));
  return msg.result;
}

/** Pergunta à ferramenta `aprovar`. null = liberado; texto = motivo da recusa. */
export async function askApproval(env: Record<string, string | undefined>, command: string, cwd?: string): Promise<string | null> {
  const url = env[PLUGIN_ENV.url];
  const auth = env[PLUGIN_ENV.auth];
  if (!url || !auth) return 'zAgent: guarda sem endpoint de aprovação; recusado.';
  try {
    await rpc(url, auth, 1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zagent-opencode-guard', version: '1' } });
    const res = await rpc(url, auth, 2, 'tools/call', { name: 'aprovar', arguments: { tool_name: 'Bash', input: { command, ...(cwd ? { cwd } : {}) } } });
    const d = JSON.parse(res?.content?.[0]?.text ?? '');
    if (d.behavior === 'allow') return null;
    return String(d.message || 'zAgent: comando recusado.');
  } catch (e) {
    return `zAgent: guarda não respondeu (${(e as Error).message}); recusado.`;
  }
}

/** O gancho `tool.execute.before`, testável sem o OpenCode. */
export function guardBefore(directory: string, env: Record<string, string | undefined> = process.env, home = homedir()) {
  return async (input: { tool: string }, output: { args: any }) => {
    if (input.tool === 'task') throw new Error('zAgent: subagentes (task) não são permitidos para agentes paralelos.');
    if (input.tool !== 'bash') return;
    const command = output?.args?.command;
    if (typeof command !== 'string') throw new Error('zAgent: comando inválido; recusado.');
    const cwd = typeof output.args.workdir === 'string' && output.args.workdir ? output.args.workdir : directory;
    const v = classify(command, {
      cwd,
      home,
      agentRoot: env[HOOK_ENV.root] || directory,
      isolated: env[HOOK_ENV.isolated] === '1',
      platform: process.platform === 'win32' ? 'win32' : 'posix',
    });
    if (decide(v.level, asPolicy(env[HOOK_ENV.policy]), 'worker') === 'pass') return;
    const denied = await askApproval(env, command, cwd);
    if (denied !== null) throw new Error(denied);
  };
}
