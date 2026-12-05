// Estado do monitor novo sobre o HubApi: projetos, cards, feeds, aprovações e configurações, a pilha
// de telas e as teclas globais (docs/design-tui.md, seções 4 e 5.1). Sem terminal: quem desenha é
// ./index.ts (runMonitor); os testes usam o hub falso (./fakeHub.ts).
import type { ApprovalView, HubApi, HubEvent, ProjectView, ReviewingView } from '../../core/hub/api';
import type { AgentId, ZSettings } from '../../core/settings/schema';
import type { AgentSnapshot, BoardMessage, FeedItem } from '../../core/types';
import type { ColorLevel } from '../tui/color';
import { getTheme } from '../tui/theme';
import { renderLines, seg, type Ctx, type Key, type Line, type Seg } from '../tui/screen';
import { clean, plural } from '../tui/widgets';
import { ApprovalsView } from './approvals';
import { HelpView } from './views';

export interface MonitorOptions {
  /** Projeto em foco ao abrir (padrão: o primeiro). */
  projectId?: string;
  /** Largo: um monitor por janela do tmux, `[` `]` trocam de janela. Estreito: `[` `]` trocam o projeto em foco. */
  layout?: 'wide' | 'narrow';
  colorLevel?: ColorLevel;
  ascii?: boolean;
  /** Relógio (testes). */
  now?: () => number;
  /** Layout largo: mostra a janela do projeto (tmux select-window). */
  onSwitchProject?: (projectId: string) => void | Promise<void>;
  /** Valores que uma flag da linha de comando mudou só nesta sessão. */
  sessionFlags?: { maxConcurrent?: string; policy?: string };
  /** Caminho do arquivo de configurações, para mostrar na tela. */
  settingsPath?: string;
  /** Cores do terminal, para Aparência (ex.: "256 (TERM=tmux-256color)"). */
  colorInfo?: string;
}

/** Uma tela da pilha. A de baixo é o monitor principal. */
export interface View {
  /** Nome da tela, para a ajuda (`?`). */
  name: string;
  render(app: App, W: number, H: number): Line[];
  key(app: App, k: Key): void | Promise<void>;
  /** Campo de texto ou confirmação ativa: as teclas globais não valem. */
  modal?(): boolean;
  /** Linha onde fica o foco (cursor do terminal). */
  focus?: number;
}

export type Conn = 'loading' | 'ok' | 'reconnecting' | 'down';

export class App {
  projects: ProjectView[] = [];
  pid = '';
  agents: AgentSnapshot[] = [];
  feeds = new Map<string, FeedItem[]>();
  board: BoardMessage[] = [];
  approvals: ApprovalView[] = [];
  /** Comandos que o revisor de comandos está analisando. */
  reviewing: ReviewingView[] = [];
  settings?: ZSettings;
  /** Agente dos paralelos nesta sessão, segundo o hub (vale --agent/--workers). */
  workerAgent?: AgentId;
  settingsWarnings: string[] = [];
  conn: Conn = 'loading';
  views: View[] = [];
  flashText = '';
  flashUntil = 0;
  /** Branches juntadas nesta sessão: o card ganha o selo `juntado`. */
  merged = new Map<string, { base: string; hash: string }>();
  /** Selecionado (por id, para não mudar quando a lista muda). */
  sel = '';
  /** Fim: o monitor fecha e devolve isto a quem chamou. */
  done?: (r: 'quit') => void;
  /** Avisa que é preciso redesenhar. */
  changed: () => void = () => {};
  private unsub?: () => void;
  private bellFor = new Set<string>();
  /** Sino a tocar no próximo quadro (falta 1 minuto numa aprovação). */
  bell = false;

  constructor(
    public api: HubApi,
    public opts: MonitorOptions = {},
  ) {}

  now = () => (this.opts.now ? this.opts.now() : Date.now());
  get wide() {
    return this.opts.layout === 'wide';
  }
  get project(): ProjectView | undefined {
    return this.projects.find((p) => p.id === this.pid);
  }
  get top(): View {
    return this.views[this.views.length - 1];
  }

  async init(main: View): Promise<void> {
    this.views = [main];
    this.unsub = this.api.subscribe((ev) => this.onEvent(ev));
    try {
      const [projects, approvals, s, reviewing] = await Promise.all([this.api.projects(), this.api.approvals(), this.api.getSettings(), this.api.reviewing().catch(() => [])]);
      this.reviewing = reviewing;
      this.projects = projects;
      this.approvals = approvals;
      this.settings = s.settings;
      this.workerAgent = s.workerAgent;
      this.settingsWarnings = s.warnings;
      this.pid = this.opts.projectId && projects.some((p) => p.id === this.opts.projectId) ? this.opts.projectId : (projects[0]?.id ?? '');
      await this.loadProject();
      this.conn = 'ok';
    } catch {
      this.conn = 'down';
    }
    this.changed();
  }

  close() {
    this.unsub?.();
  }

  async loadProject(): Promise<void> {
    if (!this.pid) return;
    this.agents = await this.api.agents(this.pid);
    await Promise.all(this.agents.map(async (a) => this.feeds.set(a.id, await this.api.feed(this.pid, a.id, 40))));
    if (!this.agents.some((a) => a.id === this.sel)) this.sel = this.agents[0]?.id ?? '';
  }

  onEvent(ev: HubEvent): void {
    if (this.conn === 'reconnecting' || this.conn === 'loading') this.conn = 'ok';
    switch (ev.t) {
      case 'agent': {
        if (ev.projectId !== this.pid) break;
        const i = this.agents.findIndex((a) => a.id === ev.agent.id);
        if (ev.agent.archived) {
          if (i >= 0) this.agents.splice(i, 1);
        } else if (i >= 0) this.agents[i] = ev.agent;
        else this.agents.push(ev.agent);
        if (ev.feed.length) this.feeds.set(ev.agent.id, [...(this.feeds.get(ev.agent.id) ?? []), ...ev.feed].slice(-200));
        if (!this.sel) this.sel = ev.agent.id;
        break;
      }
      case 'agent_removed':
        if (ev.projectId === this.pid) this.agents = this.agents.filter((a) => a.id !== ev.agentId);
        break;
      case 'board':
        if (ev.projectId === this.pid) this.board.push(ev.msg);
        break;
      case 'projects':
        this.projects = ev.projects;
        break;
      case 'approvals': {
        // Pedido que sumiu sem resposta daqui e já venceu: recusado por tempo.
        const ids = new Set(ev.pending.map((a) => a.id));
        for (const a of this.approvals)
          if (!ids.has(a.id) && a.expiresAt <= this.now()) this.flash(`Recusado por tempo: ${clean(a.shown.split('\n')[0])} (${clean(a.agentName)}).`);
        this.approvals = ev.pending;
        if (ev.reviewing) this.reviewing = ev.reviewing;
        break;
      }
      case 'settings':
        this.settings = ev.settings;
        this.workerAgent = ev.workerAgent ?? this.workerAgent;
        this.settingsWarnings = ev.warnings;
        break;
      case 'closing':
        this.conn = 'down';
        break;
    }
    if (!this.agents.some((a) => a.id === this.sel)) this.sel = this.agents[0]?.id ?? '';
    this.changed();
  }

  /** Aprovações ordenadas: catastróficas primeiro; dentro do nível, o que vence antes. */
  get queue(): ApprovalView[] {
    return [...this.approvals].sort((a, b) => (a.level === b.level ? a.expiresAt - b.expiresAt : a.level === 'catastrophic' ? -1 : 1));
  }

  flash(msg: string, ms = 3000) {
    this.flashText = msg;
    this.flashUntil = this.now() + ms;
    this.changed();
  }
  get flashNow(): string | undefined {
    return this.flashText && this.now() < this.flashUntil ? this.flashText : undefined;
  }

  push(v: View) {
    this.views.push(v);
    this.changed();
  }
  pop() {
    if (this.views.length > 1) this.views.pop();
    this.changed();
  }

  /** Selo de aprovações: curto (`! 2`) ou longo (`! 2 aprovações`); vazio sem pendentes. */
  approvalBadge(long: boolean): Seg[] {
    const n = this.approvals.length;
    if (!n) return [];
    const cat = this.approvals.some((a) => a.level === 'catastrophic');
    const t = (cat ? '!! ' : '! ') + (long ? plural(n, 'aprovação', 'aprovações') : String(n));
    return [seg(t, cat ? 'catastrophic' : 'warn', { bold: true })];
  }
  /** Estado da conexão no lugar do selo. */
  connBadge(): Seg[] | undefined {
    if (this.conn === 'down') return [seg('sem conexão', 'error')];
    if (this.conn === 'reconnecting') return [seg('reconectando…', 'warn')];
    return undefined;
  }

  /** Tecla: globais primeiro (fora de campo de texto), depois a tela do topo. */
  async key(k: Key): Promise<void> {
    const top = this.top;
    const modal = top.modal?.() ?? false;
    if (!modal) {
      if (k === '?' && top.name !== 'ajuda') {
        return this.push(new HelpView(top.name));
      }
      if (k === 'a' && top.name !== 'aprovações' && top.name !== 'ajuda') {
        return this.push(new ApprovalsView());
      }
      if (k === 'ctrl-c') {
        this.views = [this.views[0]];
        return this.views[0].key(this, 'ctrl-c');
      }
    }
    await top.key(this, k);
    this.changed();
  }

  /** Pinta a tela do topo: exatamente H linhas de W colunas. */
  frame(W: number, H: number): string[] {
    const ctx: Ctx = { theme: getTheme(this.settings?.ui.theme), level: this.opts.colorLevel ?? 3, ascii: this.opts.ascii };
    if (W < 40 || H < 10) return renderLines(ctx, [{ segs: [seg('Aumente a janela (mínimo 40×10).')] }], W, H);
    this.checkBell();
    return renderLines(ctx, this.top.render(this, W, H), W, H);
  }

  /** Último minuto de uma aprovação: o sino toca uma vez. */
  private checkBell() {
    // No layout largo cada monitor é de um projeto: só toca pelos pedidos dele. No estreito, a fila é global.
    for (const a of this.approvals.filter((x) => !this.wide || x.projectId === this.pid))
      if (a.expiresAt - this.now() <= 60_000 && !this.bellFor.has(a.id)) {
        this.bellFor.add(a.id);
        this.bell = true;
      }
  }

  /** Erro de uma chamada ao hub, como texto curto. */
  static why(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
  }
}
