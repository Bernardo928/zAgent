// Adaptador do Claude Code. Paralelo: `claude -p --output-format stream-json`; principal: `claude` interativo.
import { join } from 'node:path';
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

/** Eventos do `claude -p --output-format stream-json --verbose` (system, assistant, user, result). */
export function claudeParser(): StreamParser {
  let final = false;
  return {
    line(l) {
      const ev = parseJson(l);
      const out: NEvent[] = [];
      if (!ev) return out;
      const sub = ev.parent_tool_use_id ? { sub: true } : {};
      switch (ev.type) {
        case 'system':
          if (ev.subtype === 'init' && ev.session_id) out.push({ t: 'session', id: ev.session_id, model: ev.model });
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
            const blocked = /permission|denied|not allowed|bloque/i.test(text);
            out.push({ t: 'tool_error', text: short(text, 400), ...(blocked ? { blocked } : {}) });
          }
          break;
        case 'result': {
          final = true;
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
    return {
      bin: claudeBin(),
      args: ['--mcp-config', mcpFile, '--append-system-prompt-file', promptFile, '--allowedTools', MAIN_ALLOWED_TOOLS, ...ctx.extra],
      // wait_agents pode levar até 30 minutos.
      env: { MCP_TOOL_TIMEOUT: process.env.MCP_TOOL_TIMEOUT || '1800000' },
      files: [
        { path: mcpFile, content: JSON.stringify(mcpServers(ctx.mcp)) },
        { path: promptFile, content: ctx.systemPrompt },
      ],
    };
  },

  workerCommand(ctx) {
    const settingsFile = join(ctx.runDir, `worker-${ctx.agent.id}.json`);
    const allow = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'TodoWrite'];
    if (ctx.commands !== 'none') allow.push('Bash');
    if (ctx.mcp) allow.push('mcp__zagent__board_post', 'mcp__zagent__board_read');
    const files = [{ path: settingsFile, content: JSON.stringify({ permissions: { allow, deny: DENY_RULES } }, null, 2) }];

    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--settings', settingsFile];
    if (ctx.mcp) {
      const mcpFile = join(ctx.runDir, `worker-${ctx.agent.id}.mcp.json`);
      files.push({ path: mcpFile, content: JSON.stringify(mcpServers(ctx.mcp)) });
      args.push('--mcp-config', mcpFile);
    }
    if (ctx.commands === 'bypass') args.push('--dangerously-skip-permissions');
    else args.push('--permission-mode', 'acceptEdits');
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.resumeId) args.push('--resume', ctx.resumeId);
    else args.push('--append-system-prompt', ctx.systemPrompt);
    return { bin: claudeBin(), args, env: {}, stdin: ctx.prompt, files };
  },

  // Flags conferidas no `claude --help` da 2.1.335 (plano da fase 1).
  oneshotCommand(ctx) {
    const args = ['-p', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];
    if (ctx.model) args.push('--model', ctx.model);
    if (ctx.jsonSchema) args.push('--json-schema', JSON.stringify(ctx.jsonSchema));
    return { bin: claudeBin(), args, env: {}, stdin: ctx.prompt, files: [] };
  },

  parser: claudeParser,
};
