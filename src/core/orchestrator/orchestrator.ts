// Orquestrador: cria, monitora e para os agentes paralelos.
//
// Cada agente é uma CLI (Claude Code, OpenCode…) rodando sem tela, no próprio git worktree
// (branch própria). Isso evita o cenário clássico de vários agentes na mesma pasta apagando
// o trabalho uns dos outros. O que muda de uma CLI para outra fica nos backends
// (src/core/backends); onde o processo roda fica no ExecutionTarget (src/core/exec).
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { backend as registry } from '../backends/registry';
import type { AgentBackend, AgentRef, ExecutionTarget, GuardHook, NEvent, Workspace, WorkerCtx } from '../backends/types';
import { ContainerUnavailable } from '../exec/container';
import { TerminalTarget } from '../exec/terminal';
import type { AgentEvent, AgentSnapshot, AgentStatus, BoardMessage, FeedItem, IntegrationResult, Settings, WorkerPermission } from '../types';
import { fingerprint, type ProcRef } from '../util/orphan';
import { secureDir, tokenEquals } from '../util/secret';
import { cleanForTerminal, short } from '../util/text';
import { createWorktree, diffStat, git, mergeBranch } from './git';
import { REVIEWER_PROMPT, WORKER_PROMPT } from './prompts';

const FEED_LIMIT = 600;
/** Mensagens guardadas no quadro (as mais antigas saem). */
const BOARD_LIMIT = 1000;
/** Destinatários especiais do quadro: não podem ser nome de agente. */
const RESERVED = new Set(['todos', 'principal', 'all', 'main']);

/** Permissão das configurações → o que o agente pode fazer com comandos de shell. */
const COMMANDS: Record<WorkerPermission, WorkerCtx['commands']> = { safe: 'none', standard: 'guarded', full: 'bypass' };

interface AgentRuntime {
  snap: AgentSnapshot;
  feed: FeedItem[];
  seq: number;
  proc?: ChildProcess;
  baseRef?: string;
  pending: FeedItem[];
  flushTimer?: NodeJS.Timeout;
  waiters: Array<() => void>;
  queuedPrompt?: { text: string; resume: boolean };
  /** Token do endpoint MCP só deste agente (quadro de mensagens). */
  token: string;
  /** Até onde este agente já leu o quadro. */
  boardCursor: number;
  /** Ids dos agentes que precisam terminar antes (o snap.after tem os nomes, para mostrar). */
  afterIds: string[];
  /** Já juntou as branches das dependências (só na primeira execução). */
  afterPrepared?: boolean;
  /** Processo em execução (pid + impressão digital), gravado para recolher órfãos se o hub cair. */
  procRef?: ProcRef;
  /** Ocupa uma vaga do limite global (gate). */
  slot?: boolean;
  /**
   * Terminou E já fez o commit automático e o diff. Só então a próxima etapa pode começar,
   * a integração pode juntar a branch e o wait_agents pode responder.
   */
  settled?: boolean;
}

export interface SpawnRequest {
  name: string;
  task: string;
  isolate?: boolean;
  origin: 'claude' | 'user';
  /** Nomes dos agentes que precisam terminar antes (o resultado deles vai junto na tarefa). */
  after?: string[];
  /** Usa uma pasta/branch já existente em vez de criar um worktree (revisor da integração). */
  existing?: { cwd: string; branch: string; baseRef: string };
  role?: 'reviewer';
}

const TERMINAL = new Set<AgentStatus>(['done', 'failed', 'stopped', 'skipped', 'interrupted']);
/** Status em que finish() ainda aceita trocar (parado/interrompido: o processo ainda pode estar saindo). */
const REOPEN = new Set<AgentStatus>(['stopped', 'interrupted']);
const settled = (rt: { snap: { status: AgentStatus }; settled?: boolean }) => TERMINAL.has(rt.snap.status) && rt.settled === true;

/** Motivo de não ter criado o worktree, com a saída mais comum explicada. */
function worktreeError(e: unknown): string {
  if (e instanceof ContainerUnavailable) return e.message;
  const msg = String((e as Error)?.message ?? e);
  const why = /unknown revision|ambiguous argument 'HEAD'|does not have any commits|invalid reference/i.test(msg)
    ? 'o repositório ainda não tem nenhum commit (faça o primeiro commit e tente de novo)'
    : (/^(fatal|error): .*/m.exec(msg)?.[0] ?? msg.split('\n')[0]);
  return `Não consegui criar o worktree isolado: ${why}. O agente não rodou na pasta do projeto.`;
}

/** Dependências trocáveis (os testes usam um backend e um alvo falsos). */
export interface OrchestratorDeps {
  target?: ExecutionTarget;
  backend?: (id: string) => AgentBackend;
  /**
   * Guarda de comandos (fornecida pela guarda, fase 2): chamada ao montar o WorkerCtx quando os comandos
   * do agente estão em modo guardado. undefined = sem hook.
   */
  guardHook?: (agent: AgentRef, ws: Workspace | null) => GuardHook | undefined;
  /**
   * Só o app desktop (congelado na v0.2): modo guardado sem hook usa o bloqueio fixo de hoje (DENY_RULES do
   * backend) em vez de virar "sem comandos". A CLI nunca liga isto: lá, guardado sem hook = sem shell.
   */
  denylistWithoutHook?: boolean;
  /** Histórico (ProjectStore): cards, feed, quadro e integrações gravados no projeto. */
  store?: HistorySink;
  /**
   * Limite global (hub): o orquestrador pede uma vaga antes de iniciar um agente e devolve ao terminar.
   * Sem gate, vale só o maxConcurrent das configurações.
   */
  gate?: { tryAcquire(): boolean; release(): void };
}

/** O que o orquestrador grava no histórico. */
export interface HistorySink {
  saveAgent(rec: { snap: AgentSnapshot; baseRef?: string; proc?: ProcRef }): void;
  appendFeed(agentId: string, items: FeedItem[]): void;
  appendBoard(msg: BoardMessage): void;
  appendIntegration(r: IntegrationResult): void;
}

export class Orchestrator {
  private agents = new Map<string, AgentRuntime>();
  private order: string[] = [];
  private board: BoardMessage[] = [];
  private boardSeq = 0;
  private mcpBase = '';
  private mainBoardCursor = 0;

  private target: ExecutionTarget;
  private backendOf: (id: string) => AgentBackend;
  private guardHookOf?: OrchestratorDeps['guardHook'];
  private denylistWithoutHook: boolean;
  private store?: HistorySink;
  private gate?: OrchestratorDeps['gate'];

  constructor(
    private settings: () => Settings,
    private emit: (ev: AgentEvent) => void,
    private settingsDir: string,
    deps: OrchestratorDeps = {},
  ) {
    this.target = deps.target ?? new TerminalTarget();
    this.backendOf = deps.backend ?? registry;
    this.guardHookOf = deps.guardHook;
    this.denylistWithoutHook = deps.denylistWithoutHook === true;
    this.store = deps.store;
    this.gate = deps.gate;
  }

  /**
   * Recoloca os cards do histórico (já convertidos para "interrupted" quem estava ativo).
   * Os nomes continuam únicos; o quadro volta inteiro.
   */
  restore(records: Array<{ snap: AgentSnapshot; baseRef?: string; feed?: FeedItem[] }>, board: BoardMessage[] = []): void {
    for (const r of records) {
      if (this.agents.has(r.snap.id)) continue;
      const feed = (r.feed ?? []).slice(-FEED_LIMIT);
      const rt: AgentRuntime = {
        snap: { ...r.snap, baseRef: r.snap.baseRef ?? r.baseRef?.slice(0, 7) },
        feed,
        seq: feed.length ? feed[feed.length - 1].seq : 0,
        pending: [],
        waiters: [],
        token: randomUUID().replace(/-/g, ''),
        boardCursor: Infinity,
        afterIds: [],
        afterPrepared: true,
        baseRef: r.baseRef,
        settled: true,
      };
      this.agents.set(rt.snap.id, rt);
      this.order.push(rt.snap.id);
    }
    this.board = board.slice(-BOARD_LIMIT);
    this.boardSeq = Math.max(this.boardSeq, ...this.board.map((m) => m.seq), 0);
    this.mainBoardCursor = this.boardSeq;
    for (const rt of this.agents.values()) if (rt.boardCursor === Infinity) rt.boardCursor = this.boardSeq;
  }

  /** Retoma um agente interrompido (ou terminado) pela sessão da CLI; sem sessão, refaz a tarefa. */
  resume(id: string, message?: string): AgentSnapshot {
    const rt = this.get(id);
    if (!rt) throw new Error(`Agente "${id}" não existe.`);
    if (rt.snap.sessionId) {
      return this.continueAgent(id, message?.trim() || 'O zAgent foi fechado no meio da sua tarefa. Continue de onde parou e termine.');
    }
    return this.continueAgent(id, message?.trim() ? `${rt.snap.task}\n\n${message.trim()}` : rt.snap.task, false);
  }

  /** Esconde o card (fica no histórico). O worktree e a branch continuam até a limpeza. */
  archive(id: string): void {
    const rt = this.get(id);
    if (!rt) throw new Error(`Agente "${id}" não existe.`);
    if (!TERMINAL.has(rt.snap.status)) throw new Error('Pare o agente antes de arquivar o card.');
    rt.snap.archived = true;
    this.flush(rt);
  }

  /** Fechando o projeto (ou o zAgent): os ativos param e ficam "interrompidos", retomáveis. */
  interruptAll(): void {
    for (const id of this.order) {
      const rt = this.agents.get(id)!;
      if (TERMINAL.has(rt.snap.status)) continue;
      const proc = rt.proc;
      rt.snap.status = 'interrupted';
      if (proc) this.target.stop(proc, this.ref(rt));
      else void this.finish(rt, 'interrupted', 'Interrompido: o projeto foi fechado.');
    }
  }

  /** Há vaga (limite global): tenta iniciar os da fila. */
  kick(): void {
    this.pump();
  }

  /** Caminhos necessários para diff/merge/limpeza de um agente. */
  workspaceOf(id: string): { snap: AgentSnapshot; baseRef?: string } | undefined {
    const rt = this.get(id);
    return rt && { snap: rt.snap, baseRef: rt.baseRef };
  }

  /** Tira o card de vez (depois de apagar worktree e branch). */
  forget(id: string): void {
    const rt = this.get(id);
    if (!rt) return;
    if (!TERMINAL.has(rt.snap.status)) throw new Error('Pare o agente antes de apagá-lo.');
    this.agents.delete(rt.snap.id);
    this.order = this.order.filter((x) => x !== rt.snap.id);
  }

  list(): AgentSnapshot[] {
    return this.order.map((id) => this.agents.get(id)!.snap);
  }

  get(id: string): AgentRuntime | undefined {
    if (this.agents.has(id)) return this.agents.get(id);
    // Pelo nome: o mais recente com esse nome.
    return [...this.agents.values()].reverse().find((a) => a.snap.name === id);
  }

  /** URL base do servidor MCP (para dar a cada agente o endpoint do quadro). */
  setMcpBase(url: string): void {
    this.mcpBase = url.replace(/\/mcp$/, '');
  }

  /** Valida o token do endpoint de um agente: /agent/<id>. */
  agentByToken(id: string, token: string): AgentRuntime | undefined {
    const rt = this.agents.get(id);
    return rt && tokenEquals(rt.token, token) ? rt : undefined;
  }

  // ---------------------------------------------------------------- quadro de mensagens

  /** Publica no quadro. `to` = nome de um agente ou "todos". */
  post(from: string, to: string, text: string): BoardMessage {
    const target = to.trim() || 'todos';
    if (target !== 'todos' && target !== 'principal' && !this.get(target)) throw new Error(`Não existe agente "${target}".`);
    const msg: BoardMessage = { seq: ++this.boardSeq, at: Date.now(), from, to: target, text: text.trim() };
    this.board.push(msg);
    this.store?.appendBoard(msg);
    if (this.board.length > BOARD_LIMIT) this.board.splice(0, this.board.length - BOARD_LIMIT);
    for (const rt of this.agents.values()) {
      if (rt.snap.name === from) this.push(rt, 'message', `→ ${target}: ${msg.text}`);
      else if (target === 'todos' || target === rt.snap.name) this.push(rt, 'message', `← ${from}: ${msg.text}`);
      else continue;
      this.scheduleFlush(rt);
    }
    return msg;
  }

  /** Mensagens novas para `name` (enviadas a ele ou a todos, menos as dele). Avança o cursor. */
  readBoard(name: string): BoardMessage[] {
    const rt = name === 'principal' ? undefined : this.get(name);
    const cursor = rt ? rt.boardCursor : this.mainBoardCursor;
    const msgs = this.board.filter((m) => m.seq > cursor && m.from !== name && (m.to === 'todos' || m.to === name));
    if (rt) rt.boardCursor = this.boardSeq;
    else this.mainBoardCursor = this.boardSeq;
    return msgs;
  }

  boardAll(): BoardMessage[] {
    return [...this.board];
  }

  feed(id: string): FeedItem[] {
    return this.get(id)?.feed ?? [];
  }

  /**
   * Abre vários de uma vez. Antes de criar qualquer agente: dá nomes únicos, resolve as dependências
   * para ids (primeiro dentro do lote, depois entre os cards abertos) e recusa ciclos.
   */
  async spawnMany(reqs: SpawnRequest[]): Promise<AgentSnapshot[]> {
    const taken = new Set([...this.agents.values()].map((a) => a.snap.name));
    const plan = reqs.map((req, i) => {
      const asked = req.name.trim() || `agente-${this.order.length + i + 1}`;
      if (RESERVED.has(asked.toLowerCase())) throw new Error(`"${asked}" é um nome reservado do quadro; escolha outro.`);
      // Nomes únicos entre os cards abertos: dependências e mensagens usam o nome.
      let name = asked;
      for (let n = 2; taken.has(name); n++) name = `${asked}-${n}`;
      taken.add(name);
      return { req, asked, name, id: randomUUID().slice(0, 8), after: [] as string[] };
    });
    const nameOf = (id: string) => plan.find((p) => p.id === id)?.name ?? this.agents.get(id)?.snap.name ?? id;
    for (const p of plan) {
      for (const raw of p.req.after ?? []) {
        const a = raw.trim();
        if (!a) continue;
        const dep = plan.find((o) => o.asked === a || o.name === a)?.id ?? this.get(a)?.snap.id;
        if (!dep) throw new Error(`"${p.asked}" depende de "${a}", que não existe.`);
        if (dep === p.id) throw new Error(`"${p.asked}" não pode depender de si mesmo.`);
        if (!p.after.includes(dep)) p.after.push(dep);
      }
    }
    // Ciclo (a depende de b, b depende de a) travaria os dois para sempre.
    const deps = new Map(plan.map((p) => [p.id, p.after]));
    const state = new Map<string, number>();
    const visit = (id: string, path: string[]): void => {
      if (state.get(id) === 2) return;
      if (state.get(id) === 1) throw new Error(`Dependência circular: ${[...path, id].map(nameOf).join(' → ')}`);
      state.set(id, 1);
      for (const d of deps.get(id) ?? []) visit(d, [...path, id]);
      state.set(id, 2);
    };
    for (const id of deps.keys()) visit(id, []);

    const rts = plan.map((p) => this.register(p.id, p.name, p.req, p.after, p.after.map(nameOf)));
    for (const [i, rt] of rts.entries()) await this.prepare(rt, plan[i].req);
    return rts.map((rt) => rt.snap);
  }

  async spawn(req: SpawnRequest): Promise<AgentSnapshot> {
    return (await this.spawnMany([req]))[0];
  }

  /** Cria o card em "preparando": o pump() só o inicia depois que a pasta dele estiver pronta. */
  private register(id: string, name: string, req: SpawnRequest, afterIds: string[], after: string[]): AgentRuntime {
    const cfg = this.settings();
    const rt: AgentRuntime = {
      snap: {
        id,
        name,
        task: req.task,
        status: 'preparing',
        cwd: cfg.workspace,
        isolated: false,
        backend: cfg.workerAgent ?? 'claude',
        createdAt: Date.now(),
        costUsd: 0,
        turns: 0,
        toolCalls: 0,
        tokensOut: 0,
        activity: 'Preparando a pasta do agente…',
        origin: req.origin,
        after: after.length ? after : undefined,
        role: req.role,
      },
      feed: [],
      seq: 0,
      pending: [],
      waiters: [],
      queuedPrompt: { text: req.task, resume: false },
      token: randomUUID().replace(/-/g, ''),
      boardCursor: 0,
      afterIds,
    };
    this.agents.set(id, rt);
    this.order.push(id);
    this.flush(rt);
    return rt;
  }

  /** Cria a pasta isolada do agente (worktree) e o põe na fila (ou esperando as dependências). */
  private async prepare(rt: AgentRuntime, req: SpawnRequest): Promise<void> {
    const cfg = this.settings();
    if (req.existing) {
      rt.snap.cwd = req.existing.cwd;
      rt.snap.branch = req.existing.branch;
      rt.snap.isolated = true;
      rt.baseRef = req.existing.baseRef;
      rt.snap.baseRef = req.existing.baseRef.slice(0, 7);
    } else if (req.isolate ?? cfg.isolate) {
      let ws: Workspace | null;
      try {
        ws = await this.target.prepare(this.ref(rt), cfg.workspace);
      } catch (e) {
        // Num repositório git, sem worktree o agente não começa: nunca roda no seu checkout.
        if (rt.snap.status === 'preparing') await this.finish(rt, 'failed', worktreeError(e));
        return;
      }
      if (ws) this.useWorkspace(rt, ws);
      else this.push(rt, 'stderr', 'A pasta não é um repositório git: o agente trabalha direto nela, sem worktree isolado.');
    }
    if (rt.snap.status !== 'preparing') return this.flush(rt); // parado enquanto preparava
    rt.snap.status = rt.afterIds.length ? 'waiting' : 'queued';
    rt.snap.activity = rt.afterIds.length ? `Esperando ${rt.snap.after!.join(', ')}` : 'Na fila';
    this.flush(rt);
    this.pump();
  }

  /** Manda uma nova mensagem para um agente que já terminou (retoma a mesma sessão). */
  continueAgent(id: string, message: string, sameSession = true): AgentSnapshot {
    const rt = this.get(id);
    if (!rt) throw new Error(`Agente "${id}" não existe.`);
    if (!TERMINAL.has(rt.snap.status)) throw new Error(`Agente "${rt.snap.name}" ainda está ${rt.snap.status}.`);
    rt.snap.status = 'queued';
    rt.snap.activity = 'Na fila';
    rt.snap.archived = undefined;
    rt.snap.result = undefined;
    rt.snap.error = undefined;
    rt.snap.endedAt = undefined;
    rt.queuedPrompt = { text: message, resume: sameSession && !!rt.snap.sessionId };
    this.push(rt, 'system', `Nova mensagem: ${message}`);
    this.flush(rt);
    this.pump();
    return rt.snap;
  }

  stop(id: string): AgentSnapshot {
    const rt = this.get(id);
    if (!rt) throw new Error(`Agente "${id}" não existe.`);
    if (rt.snap.status === 'queued' || rt.snap.status === 'waiting' || rt.snap.status === 'preparing') {
      void this.finish(rt, 'stopped', 'Cancelado antes de começar.');
    } else if (rt.proc && rt.snap.status === 'running') {
      rt.snap.status = 'stopped';
      this.target.stop(rt.proc, this.ref(rt));
    } else if (rt.snap.status === 'running') {
      // Ainda preparando (juntando branches): não há processo para matar.
      void this.finish(rt, 'stopped', 'Parado por você.');
    }
    return rt.snap;
  }

  stopAll(): void {
    for (const id of this.order) {
      const rt = this.agents.get(id)!;
      if (!TERMINAL.has(rt.snap.status)) this.stop(id);
    }
  }

  /** Ao fechar o zAgent: para os agentes e apaga os arquivos com token deles. */
  shutdown(): void {
    this.interruptAll();
    for (const rt of this.agents.values()) this.target.dispose(this.ref(rt));
  }

  /** Tira o card da tela. Não apaga o worktree nem a branch: o trabalho fica salvo. */
  dismiss(id: string): void {
    const rt = this.get(id);
    if (!rt) return;
    if (!TERMINAL.has(rt.snap.status)) throw new Error('Pare o agente antes de fechar o card.');
    this.agents.delete(rt.snap.id);
    this.order = this.order.filter((x) => x !== rt.snap.id);
  }

  /** Espera os agentes terminarem (ou o tempo acabar). Um id ou nome que não existe é erro. */
  async waitFor(ids: string[] | undefined, timeoutMs: number): Promise<AgentSnapshot[]> {
    const targets = (ids?.length ? ids : this.order).map((i) => {
      const rt = this.get(i);
      if (!rt) throw new Error(`Agente "${i}" não existe.`);
      return rt;
    });
    const pending = targets.filter((t) => !settled(t));
    if (!pending.length) return targets.map((t) => t.snap);
    return new Promise((res) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        res(targets.map((t) => t.snap));
      };
      const timer = setTimeout(finish, timeoutMs);
      for (const t of pending) {
        t.waiters.push(() => {
          if (targets.every((x) => settled(x))) finish();
        });
      }
    });
  }

  // ---------------------------------------------------------------- interno

  private running(): number {
    return [...this.agents.values()].filter((a) => a.snap.status === 'running').length;
  }

  private pump(): void {
    // 1) Libera (ou pula) quem estava esperando dependências.
    for (const id of this.order) {
      const rt = this.agents.get(id)!;
      if (rt.snap.status !== 'waiting') continue;
      const deps = rt.afterIds.map((d) => this.agents.get(d));
      // Etapa anterior que falhou, foi parada, pulada ou fechada: esta não começa.
      const bad = deps.findIndex((d) => !d || (d.snap.status !== 'done' && TERMINAL.has(d.snap.status) && d.settled));
      if (bad >= 0) {
        void this.finish(rt, 'skipped', `Pulado: a etapa anterior "${rt.snap.after?.[bad] ?? '?'}" não terminou com sucesso.`);
        continue;
      }
      if (deps.every((d) => d!.snap.status === 'done' && d!.settled)) {
        rt.snap.status = 'queued';
        rt.snap.activity = 'Na fila';
        this.push(rt, 'system', `Etapas anteriores concluídas: ${(rt.snap.after ?? []).join(', ')}`);
        this.flush(rt);
      }
    }
    // 2) Começa os da fila, respeitando o limite de agentes ao mesmo tempo.
    const max = Math.max(1, this.settings().maxConcurrent);
    for (const id of this.order) {
      if (this.running() >= max) return;
      const rt = this.agents.get(id)!;
      if (rt.snap.status !== 'queued' || !rt.queuedPrompt) continue;
      if (this.gate) {
        if (!this.gate.tryAcquire()) return;
        rt.slot = true;
      }
      void this.start(rt);
    }
  }

  /**
   * Antes de um agente com dependências começar: junta as branches das etapas anteriores
   * no worktree dele (para ele partir do código delas) e monta o contexto com os resultados.
   */
  private async prepareAfter(rt: AgentRuntime): Promise<string> {
    const deps = rt.afterIds.map((d) => this.agents.get(d)).filter((d): d is AgentRuntime => !!d);
    const lines: string[] = [];
    for (const d of deps) {
      let merged = '';
      if (rt.snap.isolated && d.snap.branch && d.snap.branch !== rt.snap.branch) {
        const r = await mergeBranch(rt.snap.cwd, d.snap.branch, `zagent: traz o trabalho de ${d.snap.name}`);
        if (r.ok) {
          merged = ' (o código dela já está nesta pasta)';
          this.push(rt, 'system', `Juntou a branch de ${d.snap.name}: ${d.snap.branch}`);
        } else {
          merged = ` (NÃO foi possível juntar a branch ${d.snap.branch} por conflito; veja com git diff se precisar)`;
          this.push(rt, 'stderr', `Conflito ao juntar ${d.snap.branch}; começando sem o código dessa etapa.`);
        }
      }
      lines.push(`## Etapa anterior: ${d.snap.name}${merged}\nTarefa: ${d.snap.task}\nResultado:\n${d.snap.result ?? '(sem resumo)'}`);
    }
    return lines.length ? `Contexto: estas etapas terminaram antes de você.\n\n${lines.join('\n\n')}\n\n---\n\nSua tarefa:\n` : '';
  }

  /** Commita o que o agente deixou sem commit, para a branch dele carregar todo o trabalho. */
  private async autoCommit(rt: AgentRuntime): Promise<void> {
    if (!rt.snap.isolated) return;
    try {
      if (await this.target.collect(this.workspace(rt), this.ref(rt))) {
        this.push(rt, 'system', 'O zAgent commitou as mudanças que o agente deixou sem commit.');
      }
    } catch (e) {
      this.push(rt, 'stderr', `Não consegui commitar as mudanças restantes: ${(e as Error).message.split('\n')[0]}`);
    }
  }

  // ---------------------------------------------------------------- integração

  /**
   * Junta as branches dos agentes concluídos numa branch nova de integração (num worktree próprio).
   * Conflitos não travam: a branch com conflito fica de fora e é listada. A main nunca é tocada.
   * Com `verify`, abre um agente revisor nessa branch para rodar build/testes e corrigir a integração.
   */
  async integrate(opts: { ids?: string[]; verify?: boolean; instructions?: string } = {}): Promise<IntegrationResult> {
    const cfg = this.settings();
    const chosen = (opts.ids?.length ? opts.ids.map((i) => this.get(i)) : this.order.map((i) => this.agents.get(i)))
      .filter((x): x is AgentRuntime => !!x && x.snap.role !== 'reviewer');
    const ready = chosen.filter((a) => a.snap.status === 'done' && a.settled && a.snap.isolated && a.snap.branch);
    const skipped = chosen.filter((a) => !ready.includes(a)).map((a) => `${a.snap.name} (${a.snap.status})`);
    if (!ready.length) throw new Error('Nenhum agente concluído com branch própria para juntar.');

    const top = await git(['rev-parse', '--show-toplevel'], cfg.workspace);
    const ws = await createWorktree(top, `integracao-${randomUUID().slice(0, 6)}`);
    const branch = ws.branch!;
    const path = ws.cwd;

    const merged: string[] = [];
    const conflicts: IntegrationResult['conflicts'] = [];
    for (const a of ready) {
      const r = await mergeBranch(path, a.snap.branch!, `zagent: integra ${a.snap.name}`);
      if (r.ok) merged.push(a.snap.name);
      else conflicts.push({ agent: a.snap.name, branch: a.snap.branch!, files: r.files });
    }

    const result: IntegrationResult = { branch, path, merged, conflicts, skipped };
    this.store?.appendIntegration(result);
    if (opts.verify ?? true) {
      const rev = await this.spawn({
        name: 'revisor',
        task: REVIEWER_PROMPT(merged, conflicts, opts.instructions),
        origin: 'claude',
        role: 'reviewer',
        existing: { cwd: path, branch, baseRef: ws.baseRef! },
      });
      result.reviewer = rev.name;
    }
    return result;
  }

  private ref(rt: AgentRuntime): AgentRef {
    return { id: rt.snap.id, name: rt.snap.name };
  }

  private workspace(rt: AgentRuntime): Workspace {
    return { cwd: rt.snap.cwd, branch: rt.snap.branch, baseRef: rt.baseRef, isolated: rt.snap.isolated };
  }

  private useWorkspace(rt: AgentRuntime, ws: Workspace): void {
    rt.snap.cwd = ws.cwd;
    rt.snap.branch = ws.branch;
    rt.snap.isolated = ws.isolated;
    rt.baseRef = ws.baseRef;
    rt.snap.baseRef = ws.baseRef?.slice(0, 7);
    if (ws.branch) this.push(rt, 'system', `Worktree isolado: branch ${ws.branch}`);
  }

  /** Endpoint MCP só deste agente: dá acesso ao quadro de mensagens e a mais nada. */
  private workerMcp(rt: AgentRuntime): { url: string; headers: Record<string, string> } | null {
    if (!this.mcpBase) return null;
    return { url: `${this.mcpBase}/agent/${rt.snap.id}`, headers: { Authorization: `Bearer ${rt.token}` } };
  }

  private async start(rt: AgentRuntime): Promise<void> {
    const prompt = rt.queuedPrompt!;
    rt.queuedPrompt = undefined;
    rt.snap.status = 'running';
    rt.settled = false;
    rt.snap.startedAt ??= Date.now();
    rt.snap.activity = 'Iniciando…';
    let text = prompt.text;
    if (!prompt.resume && rt.snap.after?.length && !rt.afterPrepared) {
      rt.afterPrepared = true;
      rt.snap.activity = 'Juntando o trabalho das etapas anteriores…';
      this.flush(rt);
      text = (await this.prepareAfter(rt)) + text;
      if (rt.snap.status !== 'running') return; // parado enquanto preparava
    }

    const cfg = this.settings();
    const ref = this.ref(rt);
    let backend: AgentBackend;
    let proc: ChildProcess;
    try {
      backend = this.backendOf(rt.snap.backend);
      secureDir(this.settingsDir);
      let commands = COMMANDS[cfg.workerPermission] ?? 'guarded';
      // Falha fechada: modo guardado sem hook montado vira "sem comandos", nunca "sem guarda".
      let guardHook: GuardHook | undefined;
      if (commands === 'guarded') {
        try {
          guardHook = this.guardHookOf?.(ref, rt.snap.isolated ? this.workspace(rt) : null);
        } catch (e) {
          this.push(rt, 'stderr', `Erro ao montar a guarda: ${(e as Error).message.split('\n')[0]}`);
        }
        if (!guardHook && this.denylistWithoutHook) {
          // Desktop: comandos com o bloqueio fixo (DENY_RULES), sem aprovação.
        } else if (!guardHook) {
          commands = 'none';
          this.push(rt, 'stderr', 'Guarda de comandos indisponível: este agente roda sem comandos de shell.');
        }
      }
      const launch = backend.workerCommand({
        agent: ref,
        prompt: text,
        resumeId: prompt.resume ? rt.snap.sessionId : undefined,
        cwd: rt.snap.cwd,
        model: cfg.workerModel || undefined,
        systemPrompt: WORKER_PROMPT,
        commands,
        exec: this.target.kindOf?.(ref) ?? this.target.kind,
        mcp: this.workerMcp(rt) ?? undefined,
        guardHook,
        runDir: this.settingsDir,
      });
      // Modelo do card até a CLI informar o real (o OpenCode não informa): o pedido, ou o padrão da CLI.
      const m = launch.args.indexOf('--model');
      rt.snap.model ??= m >= 0 ? launch.args[m + 1] : `padrão do ${backend.label}`;
      proc = this.target.launch({ ...launch, passEnv: backend.authEnv }, this.workspace(rt), ref);
    } catch (e) {
      void this.finish(rt, 'failed', `Não consegui iniciar o ${rt.snap.backend}: ${(e as Error).message}`);
      return;
    }
    rt.proc = proc;
    if (proc.pid) rt.procRef = { pid: proc.pid, fp: fingerprint(proc.pid) };
    const parser = backend.parser();
    const apply = (evs: NEvent[]) => {
      for (const ev of evs) this.apply(rt, ev);
      this.scheduleFlush(rt);
    };

    let buf = '';
    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) apply(parser.line(line));
      }
    });
    let errTail = '';
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (chunk: string) => {
      errTail = (errTail + chunk).slice(-2000);
    });
    proc.on('error', (e) => this.finish(rt, 'failed', `Erro ao executar o ${backend.id}: ${e.message}`));
    rt.snap.exitCode = undefined;
    proc.on('close', (code) => {
      if (buf.trim()) apply(parser.line(buf.trim()));
      rt.proc = undefined;
      rt.procRef = undefined;
      rt.snap.exitCode = code;
      this.scheduleFlush(rt);
      // Parado por você: o "final" da CLI (se vier) não conta.
      if (rt.snap.status === 'stopped') return this.finish(rt, 'stopped', 'Parado por você.');
      if (rt.snap.status === 'interrupted') return this.finish(rt, 'interrupted', 'Interrompido: o projeto foi fechado.');
      apply(parser.end(code, errTail));
    });
    this.flush(rt);
  }

  /** Aplica um evento normalizado de qualquer CLI ao card do agente. */
  private apply(rt: AgentRuntime, ev: NEvent): void {
    const s = rt.snap;
    switch (ev.t) {
      case 'session':
        s.sessionId = ev.id;
        if (ev.model) s.model = ev.model;
        break;
      case 'text':
        this.push(rt, 'text', (ev.sub ? '↳ ' : '') + ev.text);
        s.activity = short(ev.text, 120);
        break;
      case 'tool':
        s.toolCalls++;
        s.activity = `${ev.tool} · ${ev.summary}`;
        this.push(rt, 'tool', (ev.sub ? '↳ ' : '') + ev.summary, ev.tool);
        break;
      case 'tool_error':
        this.push(rt, 'tool_error', (ev.blocked ? 'Bloqueado: ' : '') + ev.text);
        break;
      case 'notice':
        this.push(rt, 'stderr', ev.text);
        s.activity = short(ev.text, 120);
        break;
      case 'usage':
        s.tokensOut += ev.tokensOut ?? 0;
        s.costUsd += ev.costUsd ?? 0;
        s.turns += ev.turns ?? 0;
        break;
      case 'final':
        if (s.status === 'running') void this.finish(rt, ev.ok ? 'done' : 'failed', ev.text);
        break;
    }
  }

  private async finish(rt: AgentRuntime, status: AgentSnapshot['status'], text: string): Promise<void> {
    if (TERMINAL.has(rt.snap.status) && !REOPEN.has(rt.snap.status)) return;
    if (rt.settled && REOPEN.has(rt.snap.status)) return; // já finalizado
    rt.snap.status = status;
    rt.snap.endedAt = Date.now();
    if (status === 'done') {
      rt.snap.result = text;
      rt.snap.activity = 'Concluído';
      this.push(rt, 'result', text || '(sem resumo)');
    } else {
      rt.snap.error = text;
      rt.snap.activity = status === 'stopped' ? 'Parado' : status === 'skipped' ? 'Pulado' : status === 'interrupted' ? 'Interrompido; r retoma' : 'Falhou';
      this.push(rt, status === 'failed' ? 'tool_error' : 'system', text);
    }
    if (rt.proc && rt.snap.status !== 'running') {
      const proc = rt.proc;
      // Terminou pelo "final" da CLI: ela costuma sair sozinha (e o código de saída vale); se não sair, para.
      if (status === 'done' || status === 'failed') {
        setTimeout(() => {
          if (rt.proc === proc) this.target.stop(proc, this.ref(rt));
        }, 2000).unref();
      } else this.target.stop(proc, this.ref(rt));
    }
    this.target.dispose(this.ref(rt));
    if (status === 'done') await this.autoCommit(rt);
    await this.computeDiff(rt);
    rt.settled = true;
    this.flush(rt);
    if (rt.slot) {
      // Vaga global devolvida só depois do commit automático e do diff (o card já mostra o fim).
      rt.slot = false;
      this.gate?.release();
    }
    const waiters = rt.waiters.splice(0);
    waiters.forEach((w) => w());
    this.pump();
  }

  private async computeDiff(rt: AgentRuntime): Promise<void> {
    if (!rt.snap.isolated || !rt.baseRef) return;
    const stat = await diffStat(rt.snap.cwd, rt.baseRef);
    if (stat) rt.snap.diffStat = stat;
  }

  private push(rt: AgentRuntime, kind: FeedItem['kind'], text: string, tool?: string): void {
    // Ponto único: todo texto de agente que vai para o feed (e para a tela) passa pelo filtro.
    const item: FeedItem = { seq: ++rt.seq, at: Date.now(), kind, text: cleanForTerminal(text), tool };
    rt.feed.push(item);
    if (rt.feed.length > FEED_LIMIT) rt.feed.splice(0, rt.feed.length - FEED_LIMIT);
    rt.pending.push(item);
  }

  private scheduleFlush(rt: AgentRuntime): void {
    if (rt.flushTimer) return;
    rt.flushTimer = setTimeout(() => this.flush(rt), 80);
  }

  private flush(rt: AgentRuntime): void {
    if (rt.flushTimer) clearTimeout(rt.flushTimer);
    rt.flushTimer = undefined;
    const feed = rt.pending.splice(0);
    this.store?.saveAgent({ snap: rt.snap, baseRef: rt.baseRef, proc: rt.procRef });
    this.store?.appendFeed(rt.snap.id, feed);
    this.emit({ agent: { ...rt.snap }, feed });
  }
}
