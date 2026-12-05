// Adaptador do Claude Code. Paralelo: `claude -p --output-format stream-json`; principal: `claude` interativo.
//
// Nunca usar `--bare`: ele desliga também os hooks passados por `--settings`, onde fica a guarda
// de comandos (docs/pesquisa.md, seção 1.5).
import { join } from 'node:path';
import { z } from 'zod';
import { GUARD_TOOL } from '../guard/mcpTool';
import { HOOK_ENV, hookSettings } from '../guard/hookConfig';
import { MAIN_ALLOWED_TOOLS } from '../orchestrator/prompts';
import { short } from '../util/text';
import { contentText, exitFinal, parseJson, summarizeTool } from './common';
import { claudeBin } from './resolveBin';
import type { AgentBackend, NEvent, StreamParser } from './types';

/**
 * Comandos que os agentes paralelos nunca podem rodar.
 * Atenção: bloqueio por padrão de texto é uma rede de segurança, não uma garantia
 * (`bash -c "..."` ou um script podem contornar). O isolamento por worktree é a proteção principal.
 */
export const DENY_RULES = [
  'Bash(git push *)',
  'Bash(git push)',
  'Bash(git reset --hard *)',
  'Bash(git reset --hard)',
  'Bash(git clean *)',
  'Bash(git rebase *)',
  'Bash(git branch -D *)',
  'Bash(git worktree *)',
  'Bash(git checkout main*)',
  'Bash(git checkout master*)',
  'Bash(git switch *)',
  'Bash(rm -rf *)',
  'Bash(rm -fr *)',
  'Bash(sudo *)',
  'Bash(*DROP DATABASE*)',
  'Bash(*drop database*)',
  'Bash(*DROP TABLE*)',
  'Bash(*drop table*)',
  'Bash(*TRUNCATE*)',
  'Bash(*prisma migrate reset*)',
  'Bash(*db push --force-reset*)',
];

const mcpServers = (mcp: { url: string; headers: Record<string, string> }) =>
  ({ mcpServers: { zagent: { type: 'http', url: mcp.url, headers: mcp.headers } } });

const rule = z.string().regex(/^[A-Za-z_][\w-]*(\(.+\))?$/);
/**
 * O `--settings` do agente paralelo. Esquema estrito porque um valor que o claude não aceita
 * (ex.: `onFailure: "xyz"`) faz ele descartar o arquivo inteiro em silêncio, junto com as regras deny
 * (docs/pesquisa.md, 1.3, ponto 6). Melhor o agente não começar.
 */
const WorkerSettings = z.strictObject({
  // false explícito vence um `.claude/settings*.json` do projeto com true, que desligaria os hooks daqui.
  disableAllHooks: z.literal(false),
  // Opcional: o agente principal só leva o hook (as permissões são as suas).
  permissions: z.strictObject({ allow: z.array(rule), deny: z.array(rule) }).optional(),
  hooks: z
    .strictObject({
      PreToolUse: z.array(
        z.strictObject({
          matcher: z.string().min(1),
          hooks: z.array(
            z.strictObject({
              type: z.literal('command'),
              command: z.string().min(1),
              timeout: z.number().int().positive().optional(),
              // Sem "block", um hook que trava ou falha deixa o comando rodar.
              onFailure: z.literal('block'),
            }),
          ),
        }),
      ),
    })
    .optional(),
});
export type WorkerSettings = z.infer<typeof WorkerSettings>;

/** Valida e serializa o `--settings` do agente paralelo. Lança erro se algo não passar. */
export function workerSettingsJson(s: WorkerSettings): string {
  const r = WorkerSettings.safeParse(s);
  if (!r.success) throw new Error(`settings do agente inválido: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return JSON.stringify(r.data, null, 2);
}

/** Id de sessão do Claude aceito no --resume. */
export const CLAUDE_SESSION_RE = /^[0-9a-fA-F-]{8,64}$/;

/** Erro de ferramenta que foi recusa (regra, hook da guarda ou falta de aprovação). */
const BLOCKED_RE = /permission|denied|not allowed|bloque|^PreToolUse:\S+ hook error|requires approval/i;

/** Eventos do `claude -p --output-format stream-json --verbose` (system, assistant, user, result). */
export function claudeParser(): StreamParser {
  let final = false;
  // Ferramentas recusadas (system/permission_denied): o tool_result delas sai marcado como bloqueado.
  const denied = new Set<string>();
  return {
    line(l) {
      const ev = parseJson(l);
      const out: NEvent[] = [];
      if (!ev) return out;
      const sub = ev.parent_tool_use_id ? { sub: true } : {};
      switch (ev.type) {
        case 'system':
          if (ev.subtype === 'init' && ev.session_id) out.push({ t: 'session', id: ev.session_id, model: ev.model });
          else if (ev.subtype === 'permission_denied' && ev.tool_use_id) denied.add(ev.tool_use_id);
          else if (ev.subtype === 'api_retry') {
            const err = [ev.error_status, ev.error].filter(Boolean).join(' ');
            const wait = ev.retry_delay_ms ? `; nova tentativa em ${(ev.retry_delay_ms / 1000).toFixed(1)} s` : '';
            out.push({ t: 'notice', text: `API recusou (${err || 'erro'}): tentativa ${ev.attempt ?? '?'} de ${ev.max_retries ?? '?'}${wait}` });
          } else if (ev.subtype === 'task_started') {
            out.push({ t: 'text', text: `Subagente começou: ${short(String(ev.description ?? ''), 200)}`, sub: true });
          } else if (ev.subtype === 'task_notification') {
            const text = `Subagente ${ev.status === 'completed' ? 'terminou' : String(ev.status ?? 'parou')}: ${short(String(ev.summary ?? ''), 300)}`;
            out.push(ev.status === 'completed' ? { t: 'text', text, sub: true } : { t: 'tool_error', text, sub: true });
          }
          // task_progress e task_updated: o progresso já chega pelos eventos do próprio subagente.
          break;
        case 'assistant': {
          const tokens = ev.message?.usage?.output_tokens;
          if (tokens) out.push({ t: 'usage', tokensOut: tokens });
          for (const b of ev.message?.content ?? []) {
            if (b.type === 'text' && b.text?.trim()) out.push({ t: 'text', text: b.text.trim(), ...sub });
            else if (b.type === 'tool_use') out.push({ t: 'tool', tool: b.name, summary: summarizeTool(b.name, b.input), ...sub });
          }
          break;
        }
        case 'user':
          for (const b of ev.message?.content ?? []) {
            if (b.type !== 'tool_result' || !b.is_error) continue;
            const text = contentText(b.content);
            const blocked = denied.has(b.tool_use_id) || BLOCKED_RE.test(text);
            out.push({ t: 'tool_error', text: short(text, 400), ...sub, ...(blocked ? { blocked } : {}) });
          }
          break;
        case 'result': {
          final = true;
          // Erro da API sai com subtype "success" e is_error true: is_error decide.
          const ok = !(ev.is_error || (ev.subtype && ev.subtype !== 'success'));
          out.push({ t: 'usage', costUsd: ev.total_cost_usd ?? 0, turns: ev.num_turns ?? 0 });
          out.push({ t: 'final', ok, text: ok ? String(ev.result ?? '') : String(ev.result || ev.subtype || 'Falhou') });
          break;
        }
      }
      return out;
    },
    end: (code, stderrTail) => (final ? [] : [exitFinal(code, stderrTail)]),
  };
}

export const claude: AgentBackend = {
  id: 'claude',
  label: 'Claude Code',
  installHint: 'npm install -g @anthropic-ai/claude-code',
  caps: { main: true, worker: true, resume: true, mcp: 'http', guard: 'hook', oneshot: true, cost: true, verified: 'fixtures' },
  authEnv: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL'],

  resolve() {
    const path = claudeBin();
    return path === 'claude' ? null : { path };
  },

  mainCommand(ctx) {
    const mcpFile = join(ctx.runDir, `main-${ctx.tag}.mcp.json`);
    const promptFile = join(ctx.runDir, `main-${ctx.tag}.prompt.md`);
    const args = ['--mcp-config', mcpFile, '--append-system-prompt-file', promptFile, '--allowedTools', MAIN_ALLOWED_TOOLS];
    // wait_agents pode levar até 30 minutos.
    const env: Record<string, string> = { MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || '1800000' };
    const files = [
      { path: mcpFile, content: JSON.stringify(mcpServers(ctx.mcp)) },
      { path: promptFile, content: ctx.systemPrompt },
    ];
    if (ctx.guardHook) {
      // Guarda no principal: o hook pede (`ask`) e o Claude abre o prompt nativo na aba.
      const settingsFile = join(ctx.runDir, `main-${ctx.tag}.settings.json`);
      files.push({ path: settingsFile, content: workerSettingsJson({ disableAllHooks: false, hooks: hookSettings(ctx.guardHook) }) });
      args.push('--settings', settingsFile);
      Object.assign(env, ctx.guardHook.env);
    }
    return { bin: claudeBin(), args: [...args, ...ctx.extra], env, files };
  },

  workerCommand(ctx) {
    const settingsFile = join(ctx.runDir, `worker-${ctx.agent.id}.json`);
    const allow = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite'];
    if (ctx.commands !== 'none') allow.push('Bash');
    if (ctx.mcp) allow.push('mcp__zagent__board_post', 'mcp__zagent__board_read');
    const guard = ctx.commands === 'guarded' ? ctx.guardHook : undefined;
    // Com a guarda, quem recusa é ela (com revisor e aprovação); uma regra deny passaria por cima de você.
    const settings = workerSettingsJson({
      disableAllHooks: false,
      permissions: { allow, deny: guard ? [] : DENY_RULES },
      ...(guard ? { hooks: hookSettings(guard) } : {}),
    });
    const files = [{ path: settingsFile, content: settings }];

    // Isolado do projeto: sem .claude/settings*.json (podem desligar os hooks da guarda) e sem o .mcp.json
    // dele, que o `-p` carrega sem a tela de confiança (docs/pesquisa.md, 1.5).
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'user', '--settings', settingsFile, '--strict-mcp-config'];
    if (ctx.mcp) {
      const mcpFile = join(ctx.runDir, `worker-${ctx.agent.id}.mcp.json`);
      files.push({ path: mcpFile, content: JSON.stringify(mcpServers(ctx.mcp)) });
      args.push('--mcp-config', mcpFile);
    }
    // Seguro: sem Bash nenhum. Só tirar da allowlist não basta: o acceptEdits aprova sozinho rm, mv, cp e sed na pasta.
    if (ctx.commands === 'none') args.push('--disallowedTools', 'Bash');
    // O `ask` do hook (e o que pediria aprovação) vai para a ferramenta `aprovar` do MCP do agente.
    // Sem MCP não há quem aprove: o `ask` vira recusa (docs/pesquisa.md, ponto 5).
    if (guard && ctx.mcp) args.push('--permission-prompt-tool', `mcp__zagent__${GUARD_TOOL}`);
    if (ctx.commands === 'bypass') args.push('--dangerously-skip-permissions');
    else args.push('--permission-mode', 'acceptEdits');
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.resumeId) {
      // O id vem do .zagent/state, que o repositório pode trazer: "--dangerously-skip-permissions" no lugar
      // do id viraria flag. Só UUID, e colado com "=".
      if (!CLAUDE_SESSION_RE.test(ctx.resumeId)) throw new Error(`id de sessão inválido; não retomado: ${short(ctx.resumeId, 80)}`);
      args.push(`--resume=${ctx.resumeId}`);
    }
    else args.push('--append-system-prompt', ctx.systemPrompt);
    // Com o padrão (10), uma chave inválida (401) fica minutos tentando de novo.
    const env: Record<string, string> = { CLAUDE_CODE_MAX_RETRIES: process.env.CLAUDE_CODE_MAX_RETRIES || '2' };
    // A aprovação pode esperar você até o prazo da fila (10 min por padrão).
    // Nunca menos que o prazo da fila + 1 min: senão a chamada cai antes de você responder.
    if (guard) {
      const min = (Number(guard.env[HOOK_ENV.approvalSec]) || 600) * 1000 + 60_000;
      Object.assign(env, { MCP_TOOL_TIMEOUT: String(Math.max(Number(process.env.MCP_TOOL_TIMEOUT) || 0, min)) }, guard.env);
    }
    return { bin: claudeBin(), args, env, stdin: ctx.prompt, files };
  },

  // Flags conferidas no `claude --help` da 2.1.335 (plano da fase 1).
  oneshotCommand(ctx) {
    const args = ['-p', '--tools', '', '--setting-sources', 'user', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.jsonSchema) args.push('--json-schema', JSON.stringify(ctx.jsonSchema));
    // Revisor tem prazo curto: erro da API não pode ficar minutos em retry.
    return { bin: claudeBin(), args, env: { CLAUDE_CODE_MAX_RETRIES: '1' }, stdin: ctx.prompt, files: [] };
  },

  parser: claudeParser,
};
