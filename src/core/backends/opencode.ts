// Adaptador do OpenCode. Paralelo: `opencode run --format json`; principal: `opencode` interativo.
// A config de cada agente (permissões, instruções e MCP) vai num arquivo próprio via OPENCODE_CONFIG,
// somada à config normal do usuário, sem alterá-la.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PLUGIN_ENV } from '../guard/opencodeGuard';
import { short } from '../util/text';
import { DENY_RULES } from './claude';
import { exitFinal, parseJson, summarizeTool } from './common';
import { opencodeBin } from './resolveBin';
import type { AgentBackend, McpEndpoint, NEvent, StreamParser } from './types';

/** As mesmas regras de DENY_RULES, no formato do OpenCode (padrões do comando bash). */
export const OPENCODE_DENY: Record<string, 'deny'> = Object.fromEntries(
  DENY_RULES.map((r) => [r.replace(/^Bash\((.*)\)$/, '$1'), 'deny' as const]),
);

/** Id de sessão do OpenCode aceito no --session (ex.: ses_…). */
export const OPENCODE_SESSION_RE = /^ses_[A-Za-z0-9]{1,64}$/;

/** Nomes das ferramentas do OpenCode no mesmo formato das do Claude Code, para o resumo e as cores. */
const OPENCODE_TOOL: Record<string, string> = {
  bash: 'Bash', read: 'Read', edit: 'Edit', write: 'Write', patch: 'Edit', multiedit: 'MultiEdit',
  glob: 'Glob', grep: 'Grep', list: 'Glob', webfetch: 'WebFetch', websearch: 'WebSearch',
  task: 'Task', todowrite: 'TodoWrite', todoread: 'TodoWrite',
};

const versions = new Map<string, string | undefined>();
function version(bin: string): string | undefined {
  if (!versions.has(bin)) {
    let v: string | undefined;
    try {
      v = /\d+(\.\d+)*/.exec(execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000, shell: process.platform === 'win32' }))?.[0];
    } catch { /* sem versão: trata como 1.x */ }
    versions.set(bin, v);
  }
  return versions.get(bin);
}

/** Versão principal: a 2.x precisa de --standalone para respeitar a config extra. */
const major = (v?: string) => Number(v?.split('.')[0]) || 1;

function resolve(): { path: string; version?: string } | null {
  const path = opencodeBin();
  return path === 'opencode' ? null : { path, version: version(path) };
}

/** dist/opencode-plugin.js, ao lado do bundle que está rodando (ZAGENT_OPENCODE_PLUGIN troca, nos testes). */
export const opencodePluginPath = () =>
  process.env.ZAGENT_OPENCODE_PLUGIN || join(typeof __dirname === 'string' ? __dirname : process.cwd(), 'opencode-plugin.js');

const remote = (mcp: McpEndpoint) => ({ zagent: { type: 'remote', url: mcp.url, headers: mcp.headers, enabled: true } });

/** Eventos do `opencode run --format json` (step_start, text, tool_use, step_finish, error). */
export function opencodeParser(): StreamParser {
  let session: string | undefined;
  /** Última resposta em texto: o OpenCode não manda um evento final com o resumo. */
  let lastText: string | undefined;
  let final = false;
  return {
    line(l) {
      const ev = parseJson(l);
      const out: NEvent[] = [];
      if (!ev) return out;
      if (ev.sessionID && ev.sessionID !== session) {
        session = String(ev.sessionID);
        out.push({ t: 'session', id: session });
      }
      const part = ev.part ?? {};
      switch (ev.type) {
        case 'text':
          if (typeof part.text === 'string' && part.text.trim()) {
            lastText = part.text.trim();
            out.push({ t: 'text', text: lastText! });
          }
          break;
        case 'tool_use': {
          const st = part.state ?? {};
          const tool = OPENCODE_TOOL[part.tool] ?? part.tool ?? 'tool';
          const summary = st.title && tool !== 'Read' && tool !== 'Edit' && tool !== 'Write' ? short(String(st.title), 140) : summarizeTool(tool, st.input ?? {});
          out.push({ t: 'tool', tool, summary });
          if (st.status === 'error') {
            const err = String(st.error ?? 'erro');
            const blocked = /rule which prevents|permission|denied|not allowed/i.test(err);
            out.push({ t: 'tool_error', text: short(blocked ? `regra do zAgent impediu: ${summary}` : err, 400), ...(blocked ? { blocked } : {}) });
          } else if (typeof st.metadata?.exit === 'number' && st.metadata.exit !== 0) {
            out.push({ t: 'tool_error', text: short(`saiu com código ${st.metadata.exit}: ${String(st.output ?? '').trim()}`, 400) });
          }
          break;
        }
        case 'step_finish':
          out.push({ t: 'usage', turns: 1, costUsd: Number(part.cost) || 0, tokensOut: Number(part.tokens?.output) || 0 });
          break;
        case 'error': {
          const e = ev.error ?? part.error ?? ev;
          const msg = String(typeof e === 'string' ? e : e?.data?.message ?? e?.message ?? JSON.stringify(e));
          lastText = undefined;
          final = true;
          out.push({ t: 'tool_error', text: short(msg, 400) }, { t: 'final', ok: false, text: msg });
          break;
        }
      }
      return out;
    },
    end(code, stderrTail) {
      if (final) return [];
      // Sem evento final: sucesso = saiu com 0, e o resumo é a última resposta em texto.
      if (code === 0 && lastText !== undefined) return [{ t: 'final', ok: true, text: lastText }];
      return [exitFinal(code, stderrTail)];
    },
  };
}

export const opencode: AgentBackend = {
  id: 'opencode',
  label: 'OpenCode',
  installHint: 'npm install -g opencode-ai',
  caps: { main: true, worker: true, resume: true, mcp: 'http', guard: 'plugin', oneshot: false, cost: true, verified: 'fixtures' },
  authEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY'],

  resolve,

  mainCommand(ctx) {
    const found = resolve();
    const configFile = join(ctx.runDir, `main-${ctx.tag}.opencode.json`);
    const promptFile = join(ctx.runDir, `main-${ctx.tag}.prompt.md`);
    const config = { $schema: 'https://opencode.ai/config.json', mcp: remote(ctx.mcp), instructions: [promptFile] };
    return {
      bin: found?.path ?? 'opencode',
      // Na 2.x, sem --standalone o OpenCode usa um servidor compartilhado e ignora a config extra.
      args: major(found?.version) >= 2 ? ['--standalone', ...ctx.extra] : ctx.extra,
      env: { OPENCODE_CONFIG: configFile },
      files: [
        { path: promptFile, content: ctx.systemPrompt },
        { path: configFile, content: JSON.stringify(config) },
      ],
    };
  },

  workerCommand(ctx) {
    const found = resolve();
    const promptFile = join(ctx.runDir, `worker-${ctx.agent.id}.prompt.md`);
    const configFile = join(ctx.runDir, `worker-${ctx.agent.id}.opencode.json`);
    // A última regra que casa vence: "*" primeiro, bloqueios depois.
    const guard = ctx.commands === 'guarded' ? ctx.guardHook : undefined;
    // Com a guarda, quem recusa é o plugin (com revisor e aprovação); um "deny" fixo passaria por cima de você.
    const bash = ctx.commands === 'none' ? 'deny' : guard ? 'allow' : { '*': 'allow', ...OPENCODE_DENY };
    const permission: Record<string, unknown> = {
      '*': 'allow',
      edit: 'allow',
      bash,
      // Fica dentro do worktree: nada de mexer em pastas de fora.
      external_directory: ctx.commands === 'bypass' ? 'allow' : 'deny',
    };
    // Subagente escaparia da guarda; a ferramenta `aprovar` é só do plugin.
    if (guard) Object.assign(permission, { task: 'deny', zagent_aprovar: 'deny' });
    const config: Record<string, unknown> = { permission, instructions: [promptFile], ...(ctx.mcp ? { mcp: remote(ctx.mcp) } : {}) };

    // --auto: no modo sem tela, pedidos de permissão viram "sim"; os "deny" continuam valendo.
    // --dir: o OpenCode decide a pasta do projeto pela variável PWD, não pela pasta do processo.
    // Sem isso, um agente "isolado" roda na pasta de onde o zAgent foi aberto.
    const args = ['run', '--format', 'json', '--auto', '--dir', ctx.cwd];
    if (major(found?.version) >= 2) args.push('--standalone', '--archived');
    // O modelo do OpenCode é "provedor/modelo"; aliases do Claude (sonnet, haiku) não servem aqui.
    if (ctx.model?.includes('/')) args.push('--model', ctx.model);
    if (ctx.resumeId) {
      // O id vem do .zagent/state (o repositório pode trazer): nunca deixar virar flag.
      if (!OPENCODE_SESSION_RE.test(ctx.resumeId)) throw new Error(`id de sessão inválido; não retomado: ${short(ctx.resumeId, 80)}`);
      args.push(`--session=${ctx.resumeId}`);
    }
    if (guard) {
      // OPENCODE_CONFIG_CONTENT vence o opencode.json e as pastas .opencode do projeto (docs/pesquisa.md, 2.1).
      // Junta com o que você já passa nela (ex.: provedor); permissões e plugin da guarda vencem.
      let user: Record<string, any> = {};
      try {
        user = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}') ?? {};
      } catch { /* conteúdo inválido: fica só o nosso */ }
      const merged = {
        ...user,
        ...config,
        mcp: { ...(user.mcp ?? {}), ...((config.mcp as object) ?? {}) },
        // O nosso por último: roda depois dos plugins da sua config (os do projeto ainda rodam depois).
        plugin: [...(Array.isArray(user.plugin) ? user.plugin : []), pathToFileURL(opencodePluginPath()).href],
      };
      const env: Record<string, string> = { ...guard.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(merged) };
      if (ctx.mcp) {
        env[PLUGIN_ENV.url] = ctx.mcp.url;
        env[PLUGIN_ENV.auth] = Object.entries(ctx.mcp.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1] ?? '';
      }
      return { bin: found?.path ?? 'opencode', args, env, stdin: ctx.prompt, files: [{ path: promptFile, content: ctx.systemPrompt }] };
    }
    return {
      bin: found?.path ?? 'opencode',
      args,
      env: { OPENCODE_CONFIG: configFile },
      stdin: ctx.prompt,
      files: [
        { path: promptFile, content: ctx.systemPrompt },
        { path: configFile, content: JSON.stringify(config, null, 2) },
      ],
    };
  },

  parser: opencodeParser,
};
