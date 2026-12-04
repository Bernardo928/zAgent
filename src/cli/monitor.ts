// Monitor de agentes no terminal: hospeda o orquestrador + servidor MCP e desenha um card por agente.
import { emitKeypressEvents } from 'node:readline';
import type { HubApi, HubEvent } from '../core/hub/api';
import { isActive, type AgentEvent, type AgentSnapshot, type FeedItem } from '../core/types';
import { cleanForTerminal } from '../core/util/text';
import { truncate, width, wrap } from '../core/util/width';

// ------------------------------------------------------------------ ANSI
const ESC = '\x1b[';
const c256 = (n: number) => (s: string) => `${ESC}38;5;${n}m${s}${ESC}39m`;
const bold = (s: string) => `${ESC}1m${s}${ESC}22m`;
const dim = (s: string) => `${ESC}2m${s}${ESC}22m`;
const inverse = (s: string) => `${ESC}7m${s}${ESC}27m`;
const C = {
  running: c256(75),
  done: c256(78),
  failed: c256(203),
  stopped: c256(246),
  queued: c256(242),
  accent: c256(215),
  warn: c256(221),
  muted: c256(244),
  text: c256(253),
};
const HUES = [75, 215, 78, 177, 204, 221, 80, 209, 141, 114];

const STATUS: Record<AgentSnapshot['status'], [string, (s: string) => string]> = {
  preparing: ['PREPARANDO', C.queued],
  waiting: ['ESPERANDO', C.queued],
  queued: ['NA FILA', C.queued],
  running: ['RODANDO', C.running],
  done: ['CONCLUÍDO', C.done],
  failed: ['FALHOU', C.failed],
  stopped: ['PARADO', C.stopped],
  skipped: ['PULADO', C.stopped],
  interrupted: ['INTERROMPIDO', C.stopped],
};

/** Nome curto (até 6 colunas) de cada ferramenta no feed. Sem a tabela, "MultiEdit" virava "tiEdit". */
const TOOL_TAG: Record<string, string> = {
  MultiEdit: 'Edit',
  NotebookEdit: 'Edit',
  WebFetch: 'Web',
  WebSearch: 'Web',
  TodoWrite: 'Todo',
  Task: 'Agente',
};
export function toolTag(tool = ''): string {
  const t = truncate(tool.startsWith('mcp__') ? 'MCP' : TOOL_TAG[tool] ?? tool, 6, '');
  return ' '.repeat(6 - width(t)) + t;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}
const fmtTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const fmtUsd = (n: number) => `US$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;

// ------------------------------------------------------------------ monitor
interface Card {
  snap: AgentSnapshot;
  feed: FeedItem[];
  hue: number;
}

type Prompt = { label: string; value: string; onSubmit: (v: string) => void };

export class Monitor {
  private cards = new Map<string, Card>();
  private order: string[] = [];
  private sel = 0;
  private expanded = false;
  private scroll = 0; // linhas a partir do fim, na visão expandida
  private prompt: Prompt | null = null;
  private notice = '';
  private noticeTimer?: NodeJS.Timeout;
  private renderTimer?: NodeJS.Timeout;
  private tick?: NodeJS.Timeout;
  private confirmQuit = false;
  private closed = false;

  private unsub?: () => void;

  constructor(
    private api: HubApi,
    /** Projeto mostrado. Com `[` e `]`, troca entre os projetos abertos no hub. */
    private projectId: string,
    private workspace: string,
    /** Sair (q): o monitor fecha o projeto em foco; quem chamou decide o resto. */
    private onQuit: (projectId: string) => void,
    /** Sem tmux: lembra o usuário de abrir o Claude em outro terminal. */
    private hint?: string,
  ) {}

  /** Eventos do hub: só os do projeto em foco viram cards. */
  private onHubEvent = (ev: HubEvent): void => {
    if (ev.t === 'agent' && ev.projectId === this.projectId) this.onEvent({ agent: ev.agent, feed: ev.feed });
    else if (ev.t === 'agent_removed' && ev.projectId === this.projectId) this.drop(ev.agentId);
    else if (ev.t === 'projects' && ev.projects.length && !ev.projects.some((p) => p.id === this.projectId)) this.act(this.switchProject(1));
    else if (ev.t === 'closing') this.onQuit(this.projectId);
  };

  /** Carrega os cards (e o feed) do projeto em foco. */
  private async load(): Promise<void> {
    const pid = this.projectId;
    const agents = await this.api.agents(pid);
    for (const a of agents) {
      const feed = await this.api.feed(pid, a.id, 600).catch(() => []);
      if (pid === this.projectId) this.onEvent({ agent: a, feed });
    }
  }

  private drop(id: string): void {
    this.cards.delete(id);
    this.order = this.order.filter((i) => i !== id);
    this.sel = Math.min(this.sel, Math.max(0, this.order.length - 1));
    this.expanded = false;
    this.schedule();
  }

  /** `[` e `]`: troca o projeto em foco (tela estreita: uma janela Agentes para todos). */
  async switchProject(step: number): Promise<void> {
    const list = await this.api.projects();
    if (!list.length) return;
    if (list.length < 2 && list[0].id === this.projectId) return this.flash('Só há um projeto aberto.');
    const i = list.findIndex((p) => p.id === this.projectId);
    const next = list[(i + step + list.length) % list.length];
    this.projectId = next.id;
    this.workspace = next.path;
    this.cards.clear();
    this.order = [];
    this.sel = 0;
    this.expanded = false;
    await this.load();
    this.render();
  }

  /** Ação no hub: o erro vira aviso na tela. */
  private act(p: Promise<unknown>): void {
    p.catch((e) => this.flash(String((e as Error).message)));
  }

  /** Recebe os eventos do orquestrador. Todo texto (do agente ou da tarefa) passa pelo filtro antes da tela. */
  onEvent = (raw: AgentEvent): void => {
    const ev: AgentEvent = JSON.parse(JSON.stringify(raw), (_k, v) => (typeof v === 'string' ? cleanForTerminal(v) : v));
    let card = this.cards.get(ev.agent.id);
    const prev = card?.snap.status;
    if (!card) {
      card = { snap: ev.agent, feed: [], hue: HUES[this.order.length % HUES.length] };
      this.cards.set(ev.agent.id, card);
      this.order.push(ev.agent.id);
    }
    card.snap = ev.agent;
    card.feed.push(...ev.feed);
    if (card.feed.length > 600) card.feed.splice(0, card.feed.length - 600);
    if (prev && prev !== ev.agent.status && (ev.agent.status === 'done' || ev.agent.status === 'failed')) {
      this.flash(`${ev.agent.name}: ${STATUS[ev.agent.status][0].toLowerCase()}`);
      process.stdout.write('\x07'); // sino: avisa mesmo com o foco no painel do Claude
    }
    this.schedule();
  };

  start(): void {
    const out = process.stdout;
    out.write(`${ESC}?1049h${ESC}?25l`);
    this.unsub = this.api.subscribe(this.onHubEvent);
    this.act(this.load());
    emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('keypress', this.onKey);
    out.on('resize', () => this.render());
    this.tick = setInterval(() => {
      if ([...this.cards.values()].some((c) => c.snap.status === 'running')) this.schedule();
    }, 1000);
    this.render();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.tick);
    this.unsub?.();
    process.stdin.off('keypress', this.onKey);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdout.write(`${ESC}0m${ESC}?25h${ESC}?1049l`);
  }

  private flash(msg: string): void {
    this.notice = msg;
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = '';
      this.schedule();
    }, 4000);
    this.schedule();
  }

  private schedule(): void {
    if (this.renderTimer || this.closed) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      this.render();
    }, 50);
  }

  private selected(): Card | undefined {
    return this.cards.get(this.order[this.sel]);
  }

  // ---------------------------------------------------------------- teclado
  private onKey = (str: string | undefined, key: { name?: string; ctrl?: boolean; sequence?: string }): void => {
    if (key.ctrl && key.name === 'c') return this.quit(false);

    if (this.prompt) {
      const p = this.prompt;
      if (key.name === 'escape') this.prompt = null;
      else if (key.name === 'return' || key.name === 'enter') {
        this.prompt = null;
        if (p.value.trim()) p.onSubmit(p.value.trim());
      } else if (key.name === 'backspace') p.value = [...p.value].slice(0, -1).join('');
      else if (str && !key.ctrl && str >= ' ') p.value += str;
      return this.render();
    }

    if (this.confirmQuit) {
      this.confirmQuit = false;
      if (str === 's' || str === 'S' || str === 'y') return this.quit(true);
      return this.render();
    }

    const card = this.selected();
    if (key.sequence === '[' || key.sequence === ']') {
      this.act(this.switchProject(key.sequence === '[' ? -1 : 1));
      return;
    }
    switch (key.name) {
      case 'up':
      case 'k':
        if (this.expanded) this.scroll += 1;
        else this.sel = Math.max(0, this.sel - 1);
        break;
      case 'down':
      case 'j':
        if (this.expanded) this.scroll = Math.max(0, this.scroll - 1);
        else this.sel = Math.min(this.order.length - 1, this.sel + 1);
        break;
      case 'pageup':
        this.scroll += 10;
        break;
      case 'pagedown':
        this.scroll = Math.max(0, this.scroll - 10);
        break;
      case 'return':
      case 'enter':
        if (card) {
          this.expanded = !this.expanded;
          this.scroll = 0;
        }
        break;
      case 'escape':
        this.expanded = false;
        break;
      case 'tab':
        if (this.order.length) this.sel = (this.sel + 1) % this.order.length;
        this.scroll = 0;
        break;
      case 'q':
        return this.quit(false);
      case 's':
        if (card) this.act(this.api.stop(this.projectId, card.snap.id));
        break;
      case 'r':
        if (card) this.act(this.api.resume(this.projectId, card.snap.id));
        break;
      case 'x':
        if (card) {
          const id = card.snap.id;
          this.act(this.api.archive(this.projectId, id).then(() => this.drop(id)));
        }
        break;
      case 'm':
        if (card) {
          this.prompt = {
            label: `Mensagem para ${card.snap.name}: `,
            value: '',
            onSubmit: (v) => this.act(this.api.continueAgent(this.projectId, card.snap.id, v)),
          };
        }
        break;
      case 'n':
        this.prompt = {
          label: 'Nome do novo agente: ',
          value: '',
          onSubmit: (name) => {
            this.prompt = {
              label: `Tarefa de ${name}: `,
              value: '',
              onSubmit: (task) => {
                this.act(this.api.spawn(this.projectId, { name, task }));
              },
            };
            this.render();
          },
        };
        break;
      case 'c':
        if (card?.snap.branch) this.flash(`merge: git merge --no-ff ${card.snap.branch}`);
        break;
      case 'i':
        // Junta tudo que terminou numa branch de integração e abre o revisor.
        this.flash('Juntando as branches…');
        this.api
          .integrate(this.projectId, { verify: true })
          .then((r) =>
            this.flash(
              `Integração em ${r.branch}: ${r.merged.length} juntada(s)` +
                (r.conflicts.length ? `, ${r.conflicts.length} com conflito (${r.conflicts.map((c) => c.agent).join(', ')})` : '') +
                '. Revisor aberto.',
            ),
          )
          .catch((e) => this.flash((e as Error).message));
        break;
    }
    this.render();
  };

  private quit(force: boolean): void {
    // Conta também quem está esperando ou preparando: sair para todos eles.
    const active = [...this.cards.values()].filter((c) => isActive(c.snap.status));
    if (active.length && !force) {
      this.confirmQuit = true;
      return this.render();
    }
    this.onQuit(this.projectId);
  }

  // ---------------------------------------------------------------- desenho
  private render(): void {
    if (this.closed) return;
    const W = Math.max(30, process.stdout.columns || 80);
    const H = Math.max(10, process.stdout.rows || 24);
    const lines: string[] = [];

    lines.push(this.header(W));
    lines.push(C.muted('─'.repeat(W)));

    const bodyH = H - 4;
    const body = !this.order.length
      ? this.empty(W, bodyH)
      : this.expanded
        ? this.expandedView(W, bodyH)
        : this.grid(W, bodyH);
    for (let i = 0; i < bodyH; i++) lines.push(body[i] ?? '');

    lines.push(C.muted('─'.repeat(W)));
    lines.push(this.footer(W));

    const frame = lines.map((l) => truncate(l, W) + `${ESC}0m${ESC}K`).join('\r\n');
    const cursor = this.prompt ? `${ESC}?25h` : `${ESC}?25l`;
    process.stdout.write(`${ESC}?25l${ESC}H${frame}${ESC}J${cursor}`);
  }

  private header(W: number): string {
    const list = [...this.cards.values()].map((c) => c.snap);
    const n = (s: AgentSnapshot['status']) => list.filter((a) => a.status === s).length;
    const cost = list.reduce((t, a) => t + a.costUsd, 0);
    const stats = [
      n('running') && C.running(`● ${n('running')} rodando`),
      n('queued') && C.queued(`● ${n('queued')} na fila`),
      n('waiting') && C.queued(`● ${n('waiting')} esperando`),
      n('done') && C.done(`● ${n('done')} concluído${n('done') > 1 ? 's' : ''}`),
      n('failed') && C.failed(`● ${n('failed')} falhou`),
      n('skipped') && C.stopped(`● ${n('skipped')} pulado${n('skipped') > 1 ? 's' : ''}`),
      cost > 0 && C.muted(fmtUsd(cost)),
    ].filter(Boolean);
    const left = `${C.accent(bold(' z '))} ${bold('Agentes')}  ${C.muted(this.workspace)}`;
    const right = stats.join('  ');
    const pad = W - width(left) - width(right) - 1;
    return pad > 1 ? left + ' '.repeat(pad) + right : truncate(left, W - width(right) - 2) + '  ' + right;
  }

  private footer(W: number): string {
    if (this.prompt) return bold(this.prompt.label) + this.prompt.value + '█';
    if (this.confirmQuit) return C.warn(bold('Há agentes que não terminaram. Parar todos e sair? (s/N)'));
    if (this.notice) return C.accent(this.notice);
    const keys = this.expanded
      ? '↑↓ rolar · esc voltar · s parar · m mensagem · c merge'
      : '↑↓ escolher · enter abrir · s parar · m mensagem · n novo · i juntar+revisar · x fechar · c merge · q sair';
    return C.muted(truncate(keys, W));
  }

  private empty(W: number, H: number): string[] {
    const where = this.hint
      ? 'Depois peça ao Claude algo como:'
      : process.env.ZAGENT_LAYOUT === 'narrow'
        ? 'Peça ao Claude, na aba Trabalho, algo como:'
        : 'Peça ao Claude, no painel ao lado, algo como:';
    const parts: Array<[string, (s: string) => string]> = [
      ['Nenhum agente ainda', bold],
      ['', C.muted],
      ...(this.hint ? ([[`Abra outro terminal nesta pasta e rode: ${this.hint}`, C.warn], ['', C.muted]] as Array<[string, (s: string) => string]>) : []),
      [where, C.muted],
      ['"use 3 agentes: um para a API, um para o front e um para os testes"', C.text],
      ['', C.muted],
      ['Cada agente aparece aqui, num card, trabalhando numa branch própria.', C.muted],
      ['Tecla n abre um agente manualmente.', C.muted],
    ];
    // Quebra as frases longas para caber em tela estreita (celular).
    const msg: string[] = [];
    for (const [t, color] of parts) {
      if (!t) msg.push('');
      else for (const l of wrap(t, Math.max(16, W - 4))) msg.push(color(l));
    }
    const top = Math.max(0, Math.floor((H - msg.length) / 2));
    const out: string[] = Array(top).fill('');
    for (const m of msg) {
      const pad = Math.max(0, Math.floor((W - width(m)) / 2));
      out.push(' '.repeat(pad) + m);
    }
    return out;
  }

  private cardHead(card: Card, W: number, selected: boolean): string {
    const a = card.snap;
    const [label, color] = STATUS[a.status];
    const elapsed = a.startedAt ? fmtElapsed((a.endedAt ?? Date.now()) - a.startedAt) : 'aguardando';
    const bar = c256(card.hue)(selected ? '▌' : '│');
    const name = selected ? inverse(bold(` ${a.name} `)) : bold(a.name);
    const meta = [
      a.backend === 'opencode' ? C.accent('OpenCode') : C.accent('Claude'),
      elapsed,
      a.toolCalls ? `${a.toolCalls} ações` : '',
      a.tokensOut ? `${fmtTok(a.tokensOut)} tok` : '',
      a.costUsd ? fmtUsd(a.costUsd) : '',
      a.role === 'reviewer' ? C.accent('revisor') : '',
      a.status === 'waiting' && a.after?.length ? C.warn(`depois de ${a.after.join(', ')}`) : '',
      a.branch ? `⎇ ${a.branch}` : C.warn('sem isolamento'),
    ].filter(Boolean);
    return `${bar} ${color('●')} ${name} ${color(label)}  ${C.muted(meta.join(' · '))}`;
  }

  private feedLine(card: Card, f: FeedItem, W: number): string {
    const bar = c256(card.hue)('│') + ' ';
    const blocked = f.kind === 'tool_error' && f.text.startsWith('Bloqueado:');
    const text = oneLine(blocked ? f.text.slice(10) : f.text);
    let tag: string;
    let body: string;
    switch (f.kind) {
      case 'tool':
        tag = c256(card.hue)(toolTag(f.tool));
        body = C.text(text);
        break;
      case 'tool_error':
        tag = blocked ? C.warn('bloq. ') : C.failed('  erro');
        body = blocked ? C.warn(text) : C.failed(text);
        break;
      case 'result':
        tag = C.done('  fim ');
        body = C.done(text);
        break;
      case 'message':
        tag = C.accent('   msg');
        body = C.accent(text);
        break;
      case 'stderr':
        tag = C.warn(' aviso');
        body = C.warn(text);
        break;
      case 'system':
        tag = C.muted('  info');
        body = C.muted(text);
        break;
      default:
        tag = C.muted('     ›');
        body = text;
    }
    return truncate(`${bar}${tag} ${body}`, W);
  }

  private cardFoot(card: Card, W: number): string {
    const a = card.snap;
    const bar = c256(card.hue)('│') + ' ';
    if (isActive(a.status)) return `${bar}${C.running('▸')} ${C.muted(oneLine(a.activity))}`;
    const info = a.diffStat ?? (a.status === 'done' ? 'concluído' : oneLine(a.error ?? ''));
    return `${bar}${C.muted('Δ')} ${a.status === 'failed' ? C.failed(info) : C.text(info)}`;
  }

  /** Visão em lista: todos os cards dividem a altura. */
  private grid(W: number, H: number): string[] {
    const n = this.order.length;
    const MIN = 4; // cabeçalho + tarefa + 1 linha de feed + rodapé
    const fitCount = Math.max(1, Math.min(n, Math.floor((H + 1) / (MIN + 1))));
    // Janela de cards visíveis em volta do selecionado.
    let first = Math.max(0, Math.min(this.sel - Math.floor(fitCount / 2), n - fitCount));
    const visible = this.order.slice(first, first + fitCount);
    const per = Math.floor((H - (visible.length - 1)) / visible.length);
    const out: string[] = [];
    visible.forEach((id, i) => {
      const card = this.cards.get(id)!;
      const idx = first + i;
      const bar = c256(card.hue)('│') + ' ';
      out.push(this.cardHead(card, W, idx === this.sel));
      out.push(bar + C.muted(truncate(oneLine(card.snap.task), W - 2)));
      const feedRows = Math.max(1, per - 3);
      const items = card.feed.slice(-feedRows);
      for (let r = 0; r < feedRows; r++) out.push(items[r] ? this.feedLine(card, items[r], W) : bar);
      out.push(this.cardFoot(card, W));
      if (i < visible.length - 1) out.push('');
    });
    if (n > visible.length) {
      out[H - 1] = C.muted(`  ${first > 0 ? '↑ ' : ''}${n - visible.length} card(s) fora da tela${first + visible.length < n ? ' ↓' : ''}`);
    }
    return out;
  }

  /** Um card ocupando tudo, com o feed completo e rolagem. */
  private expandedView(W: number, H: number): string[] {
    const card = this.selected();
    if (!card) return [];
    const a = card.snap;
    const bar = c256(card.hue)('│') + ' ';
    const out = [this.cardHead(card, W, true)];
    for (const l of wrap(a.task, W - 2).slice(0, 4)) out.push(bar + C.muted(l));
    if (a.cwd) out.push(bar + C.muted(`pasta: ${a.cwd}`));
    out.push(bar);

    const rows: string[] = [];
    for (const f of card.feed) {
      const first = this.feedLine(card, { ...f, text: '' }, W).replace(/\s+$/, '');
      const prefixLen = width(first) + 1;
      const parts = wrap(f.text, Math.max(10, W - prefixLen));
      const colored = this.feedLine(card, { ...f, text: parts[0] ?? '' }, W);
      rows.push(colored);
      for (const p of parts.slice(1)) rows.push(bar + ' '.repeat(Math.max(0, prefixLen - 2)) + p);
    }
    const room = H - out.length - 1;
    const maxScroll = Math.max(0, rows.length - room);
    this.scroll = Math.min(this.scroll, maxScroll);
    const end = rows.length - this.scroll;
    out.push(...rows.slice(Math.max(0, end - room), end));
    while (out.length < H - 1) out.push(bar);
    out.push(this.cardFoot(card, W) + (this.scroll ? C.muted(`   (↑ ${this.scroll} linhas acima do fim)`) : ''));
    return out;
  }
}
