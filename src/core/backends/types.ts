// Contratos entre o orquestrador, as CLIs de agentes (backends) e o lugar onde elas rodam (terminal ou container).
//
// Congelados no fim da fase 1: o Claude Code, o OpenCode e os próximos agentes implementam AgentBackend;
// o terminal (src/core/exec/terminal.ts) e o container (src/core/exec/container.ts, v0.3) implementam ExecutionTarget. Mudanças aqui passam pelo Programador A.
import type { ChildProcess } from 'node:child_process';

/** O agente como os backends e os alvos de execução o enxergam. */
export interface AgentRef {
  id: string;
  name: string;
}

/** Endpoint MCP do zAgent: a URL e os cabeçalhos (com o token) que a CLI usa para chamá-lo. */
export interface McpEndpoint {
  url: string;
  headers: Record<string, string>;
}

/** Guarda de comandos (fase 2): chamada antes de cada comando de shell do agente. */
export interface GuardHook {
  /** Linha de comando do hook (ex.: `node /…/dist/guard-hook.js`). */
  command: string;
  /** Variáveis de que o hook precisa (endereço e token da guarda). Vão no ambiente do agente. */
  env: Record<string, string>;
}

/** O que a CLI sabe fazer. */
export interface BackendCaps {
  /** Serve de agente principal (modo interativo). */
  main: boolean;
  /** Serve de agente paralelo (modo sem tela). */
  worker: boolean;
  /** Retoma uma sessão anterior. */
  resume: boolean;
  /** Como recebe o servidor MCP do zAgent. */
  mcp: 'http' | 'stdio' | 'none';
  /** Como a guarda de comandos se liga nela. */
  guard: 'hook' | 'plugin' | 'none';
  /** Tem modo de pergunta única, sem ferramentas (usado pelo revisor). */
  oneshot: boolean;
  /** Informa o custo em dólares. */
  cost: boolean;
  /** Comportamento conferido com saídas gravadas da CLI (fixtures) ou só pela documentação. */
  verified: 'fixtures' | 'docs';
}

/** Arquivo que precisa existir antes de lançar a CLI (configuração, instruções). */
export interface LaunchFile {
  path: string;
  content: string;
  /** Padrão 0o600: quase todos levam token. */
  mode?: number;
}

/** Como lançar a CLI. Quem monta é o backend; quem executa é o ExecutionTarget. */
export interface Launch {
  bin: string;
  args: string[];
  /** Variáveis somadas ao ambiente herdado. */
  env: Record<string, string>;
  /** Texto mandado pela entrada padrão (o prompt vai por aqui: sem problemas de aspas). */
  stdin?: string;
  /** Arquivos que o alvo grava antes de lançar e apaga quando o agente termina. */
  files: LaunchFile[];
  /**
   * Variáveis do host repassadas só pelo nome (login da CLI: as `authEnv` do backend). O terminal herda o
   * ambiente inteiro e ignora isto; o container recebe só estas.
   */
  passEnv?: string[];
}

/** Tudo que o backend precisa para montar um agente paralelo. */
export interface WorkerCtx {
  agent: AgentRef;
  /** A tarefa, ou a nova mensagem ao retomar. */
  prompt: string;
  /** Sessão a retomar (a do evento `session`). */
  resumeId?: string;
  /** Pasta onde o agente trabalha (o worktree dele). */
  cwd: string;
  model?: string;
  /** Instruções fixas dos agentes paralelos. */
  systemPrompt: string;
  /** Comandos de shell: proibidos, liberados com a guarda, ou liberados sem nenhuma checagem. */
  commands: 'none' | 'guarded' | 'bypass';
  exec: 'terminal' | 'container';
  /** Endpoint MCP só deste agente (quadro de mensagens). */
  mcp?: McpEndpoint;
  guardHook?: GuardHook;
  /** Pasta (0700) para os arquivos deste agente. */
  runDir: string;
}

/** Tudo que o backend precisa para montar o agente principal (o que conversa com você). */
export interface MainCtx {
  /** Pasta do projeto. */
  cwd: string;
  /** Servidor MCP do zAgent, com as ferramentas do agente principal. */
  mcp: McpEndpoint;
  /** Instruções do agente principal. */
  systemPrompt: string;
  /** Argumentos extras que você passou depois de `--`. */
  extra: string[];
  /** Pasta (0700) para os arquivos da sessão. */
  runDir: string;
  /** Identifica a sessão nos nomes dos arquivos (ex.: o pid do monitor). */
  tag: string;
  guardHook?: GuardHook;
}

/** Pergunta única, sem ferramentas (revisor). */
export interface OneshotCtx {
  prompt: string;
  cwd: string;
  model?: string;
  /** Esquema JSON que a resposta tem que seguir. */
  jsonSchema?: object;
}

/**
 * Evento normalizado: o que importa da saída de qualquer CLI.
 * - `sub`: veio de um subagente da própria CLI.
 * - `notice`: aviso que não é erro de ferramenta (ex.: a API recusou e a CLI vai tentar de novo).
 * - `blocked`: o erro foi uma permissão negada.
 * - `usage`: valores a somar aos totais do agente.
 * - `final`: o agente terminou; `text` é o resumo (ou o erro).
 */
export type NEvent =
  | { t: 'session'; id: string; model?: string }
  | { t: 'text' | 'tool_error' | 'notice'; text: string; sub?: boolean; blocked?: boolean }
  | { t: 'tool'; tool: string; summary: string; sub?: boolean }
  | { t: 'usage'; tokensOut?: number; costUsd?: number; turns?: number }
  | { t: 'final'; ok: boolean; text: string };

/** Lê a saída de uma execução, linha a linha. Um parser novo para cada execução. */
export interface StreamParser {
  line(l: string): NEvent[];
  /** O processo saiu. Devolve o `final` se a CLI não mandou um. */
  end(code: number | null, stderrTail: string): NEvent[];
}

/** Uma CLI de agente (Claude Code, OpenCode…). */
export interface AgentBackend {
  id: string;
  label: string;
  /** Como instalar, para mostrar quando não estiver instalada. */
  installHint: string;
  caps: BackendCaps;
  /** Nomes das variáveis de ambiente com credenciais (passadas só pelo nome ao container). */
  authEnv: string[];
  /** Acha o executável (aceita o override ZAGENT_<ID>_BIN). null = não instalado. */
  resolve(): { path: string; version?: string } | null;
  mainCommand?(ctx: MainCtx): Launch;
  workerCommand(ctx: WorkerCtx): Launch;
  oneshotCommand?(ctx: OneshotCtx): Launch;
  parser(): StreamParser;
}

/** Pasta de trabalho de um agente. */
export interface Workspace {
  cwd: string;
  branch?: string;
  /** Commit de onde a branch saiu (base do diff). */
  baseRef?: string;
  isolated: boolean;
}

/** Onde os agentes paralelos rodam: no terminal (processo local) ou num container. */
export interface ExecutionTarget {
  readonly kind: 'terminal' | 'container';
  /** Onde este agente roda (um alvo que escolhe por agente, como o do app desktop). Padrão: `kind`. */
  kindOf?(agent: AgentRef): 'terminal' | 'container';
  /**
   * Cria a pasta isolada do agente. null = o projeto não é um repositório git (o agente roda nele mesmo).
   * Num repositório git, lança erro se não conseguir: nunca roda no seu checkout.
   */
  prepare(agent: AgentRef, project: string): Promise<Workspace | null>;
  /** Grava os arquivos de `launch.files` e inicia o processo. */
  launch(launch: Launch, ws: Workspace, agent: AgentRef): ChildProcess;
  /** Para o processo e tudo que ele abriu. */
  stop(proc: ChildProcess, agent: AgentRef): void;
  /** Depois que o agente termina: commita o que ficou sem commit. true = fez um commit. */
  collect(ws: Workspace, agent: AgentRef): Promise<boolean>;
  /** Apaga os arquivos do agente (os que levam token). */
  dispose(agent: AgentRef): void;
}
