// Hook PreToolUse da guarda para o Claude Code: a decisão (pura) e como montá-lo (GuardHook e settings).
//
// O hook só classifica, não espera ninguém e não fala com o hub:
// - seguro (ou liberado pela política): "sem decisão" (exit 0 sem saída). Nunca `allow`: um `allow`
//   libera até o que o próprio Claude negaria, como escrever fora do worktree (docs/pesquisa.md, ponto 4);
// - precisa de aprovação: `ask`. No paralelo vai para a ferramenta `aprovar` (--permission-prompt-tool);
//   no principal abre o prompt nativo do Claude;
// - entrada que não dá para ler: `deny`. Erro inesperado: exit 2 (bloqueia).
// Recebe só dados não secretos pelo ambiente: tudo que vai ao `claude` fica visível ao agente.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { GuardHook } from '../backends/types';
import { classify } from './classify';
import { asPolicy, decide } from './policy';
import type { GuardMode, Policy } from './types';

export const HOOK_ENV = {
  mode: 'ZAGENT_GUARD_MODE',
  policy: 'ZAGENT_GUARD_POLICY',
  root: 'ZAGENT_GUARD_ROOT',
  isolated: 'ZAGENT_GUARD_ISOLATED',
  /** Prazo da fila de aprovações (s): o backend espera a ferramenta `aprovar` pelo menos isso. */
  approvalSec: 'ZAGENT_GUARD_APPROVAL_SEC',
} as const;

/** Prazo do hook no Claude (s). Ele só classifica: passou disso, algo travou, e o onFailure bloqueia. */
export const HOOK_TIMEOUT = 30;

export interface HookResult {
  code: 0 | 2;
  stdout?: string;
  stderr?: string;
}

const out = (decision: 'ask' | 'deny', reason: string): HookResult => ({
  code: 0,
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }),
});

/** Decide a partir do stdin do hook e do ambiente. Nunca lança. */
export function hookDecision(raw: string, env: Record<string, string | undefined>, home = homedir()): HookResult {
  try {
    let input: any;
    try {
      input = JSON.parse(raw);
    } catch {
      return out('deny', 'zAgent: a guarda não conseguiu ler a chamada; recusado.');
    }
    if (input?.tool_name !== 'Bash') return { code: 0 };
    const command = input.tool_input?.command;
    if (typeof command !== 'string') return out('deny', 'zAgent: comando inválido; recusado.');
    const mode: GuardMode = env[HOOK_ENV.mode] === 'main' ? 'main' : 'worker';
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
    const v = classify(command, {
      cwd,
      home,
      agentRoot: env[HOOK_ENV.root] || undefined,
      isolated: env[HOOK_ENV.isolated] === '1',
      platform: process.platform === 'win32' ? 'win32' : 'posix',
    });
    // Paralelo: pede sempre a partir de `dangerous`; a política atual é aplicada no hub (ferramenta `aprovar`),
    // então trocar de `auto` para `ask` vale na hora. Principal: não tem hub, aplica a política daqui.
    if (mode === 'worker' ? v.level === 'safe' : decide(v.level, asPolicy(env[HOOK_ENV.policy]), mode) === 'pass') return { code: 0 };
    const nivel = v.level === 'catastrophic' ? 'catastrófico' : 'perigoso';
    return out('ask', `zAgent: comando ${nivel} precisa de aprovação (${v.reasons[0] ?? 'sem detalhe'}).`);
  } catch (e) {
    return { code: 2, stderr: `zAgent: erro na guarda (${(e as Error)?.message ?? e}); recusado.` };
  }
}

const quote = (s: string) => (process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);

export interface GuardHookOptions {
  policy: Policy;
  /** Pasta do agente (raiz do worktree; no principal, o projeto). */
  agentRoot?: string;
  isolated: boolean;
  /** O mesmo approvalTimeoutSec do GuardService. Padrão 600. */
  approvalTimeoutSec?: number;
  /** Caminho do dist/guard-hook.js. Padrão: ao lado do bundle que está rodando. */
  script?: string;
}

/** O GuardHook (linha de comando + ambiente) de um agente. */
export function guardHookFor(mode: GuardMode, o: GuardHookOptions): GuardHook {
  const script = o.script ?? join(typeof __dirname === 'string' ? __dirname : process.cwd(), 'guard-hook.js');
  const env: Record<string, string> = {
    [HOOK_ENV.mode]: mode,
    [HOOK_ENV.policy]: o.policy,
    [HOOK_ENV.isolated]: o.isolated ? '1' : '0',
    [HOOK_ENV.approvalSec]: String(o.approvalTimeoutSec ?? 600),
  };
  if (o.agentRoot) env[HOOK_ENV.root] = o.agentRoot;
  return { command: `${quote(process.execPath)} ${quote(script)}`, env };
}

/** O trecho `hooks` do `--settings` (validado depois pelo esquema do backend Claude). */
export function hookSettings(h: GuardHook) {
  return {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command' as const, command: h.command, timeout: HOOK_TIMEOUT, onFailure: 'block' as const }] }],
  };
}
