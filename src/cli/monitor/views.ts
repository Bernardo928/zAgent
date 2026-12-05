// Telas cheias simples: moldura comum (seção 5.1), ajuda (4.9) e quadro (4.6).
// As telas do git (diff, juntar, apagar, limpeza) ficam em ./git.ts; projetos em ./projects.ts.
import { width, wrap } from '../../core/util/width';
import { blank, line, seg, type Key, type Line, type Seg } from '../tui/screen';
import { clean, fill, keyBar, para, plural, titleBar, windowed, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';

export { DiffView, MergeView, RemoveView } from './git';
export { CleanView } from './clean';
export { ProjectsView } from './projects';

/**
 * Tela cheia: barra de título (`surface`) com o selo curto de aprovações (longo a partir de 80
 * colunas), corpo e barra de teclas (ou um flash). `right` troca o selo (ex.: `simulação`).
 */
export function frame(app: App, W: number, H: number, title: Seg[], body: Line[], keys: KeyPair[], o: { right?: Seg[]; help?: boolean; bottom?: Line[]; top?: number } = {}): Line[] {
  const right = o.right ?? app.connBadge() ?? app.approvalBadge(W >= 80);
  const bottom = o.bottom ?? [keyBar(keys, W, { help: o.help, flash: app.flashNow })];
  const room = Math.max(0, H - 1 - bottom.length);
  // Corpo maior que a tela: nada some sem aviso (↑/↓ mais N).
  return [titleBar(title, right, W), ...fill(windowed(body, o.top ?? 0, room).lines, room), ...bottom];
}

/** Título de tela: nome em `accent` e negrito, contexto em `fg`. */
export const ttl = (name: string, ...ctx: string[]): Seg[] => [seg(name, 'accent', { bold: true }), ...ctx.filter(Boolean).map((c) => seg('  ' + c))];

/** Rolagem comum (↑ ↓ k j PgUp PgDn g G). Devolve o novo topo ou undefined se a tecla não rola. */
export function scrollKey(k: Key, top: number, page: number): number | undefined {
  const d: Record<string, number> = { up: -1, k: -1, down: 1, j: 1, pageup: -page, pagedown: page, g: -1e9, G: 1e9 };
  return k in d ? Math.max(0, top + d[k]) : undefined;
}

// ---------- ajuda ----------

const MONITOR_A: Array<[string, string]> = [
  ['↑↓ k j', 'escolher agente (tab também)'], ['enter', 'abrir ou fechar o detalhe'], ['s', 'parar (ou cancelar, se na fila)'],
  ['m', 'mandar mensagem (continua a sessão)'], ['r', 'retomar agente interrompido'], ['x', 'arquivar o card'],
  ['d', 'ver o diff'], ['M', 'juntar na branch do projeto'], ['D', 'apagar worktree e branch'],
];
const MONITOR_B: Array<[string, string]> = [
  ['n', 'novo agente'], ['a', 'aprovações de comandos'], ['b', 'quadro de mensagens'], ['i', 'integrar os prontos numa branch nova'],
  ['C', 'limpeza de worktrees e branches'], ['o', 'abrir projeto'], ['[ ]', 'projeto anterior e próximo'], [',', 'configurações'], ['q', 'sair do zAgent'],
];
/** Teclas de cada tela nova (seção 9.4). */
const SCREEN_KEYS: Record<string, Array<[string, string]>> = {
  quadro: [['↑↓', 'rolar'], ['PgUp PgDn', 'rolar uma página'], ['g G', 'início e fim'], ['esc q', 'voltar']],
  aprovações: [['↑↓ k j', 'escolher o pedido'], ['1', 'aprovar o pedido escolhido'], ['2', 'recusar'], ['3', 'recusar com motivo'], ['enter', 'ver o comando inteiro'], ['esc q', 'voltar']],
  diff: [['↑↓ k j', 'rolar'], ['PgUp PgDn', 'rolar uma página'], ['g G', 'início e fim'], ['tab', 'próximo arquivo (Shift+tab volta)'], ['M', 'juntar'], ['esc q', 'voltar']],
  juntar: [['s y', 'juntar'], ['d', 'ver o diff'], ['n esc q', 'cancelar'], ['m', 'no conflito: pedir ao agente'], ['D', 'no conflito: apagar']],
  apagar: [['s y', 'apagar (já juntada)'], ['nome e enter', 'apagar trabalho não juntado'], ['n esc', 'cancelar']],
  limpeza: [['↑↓', 'escolher'], ['espaço', 'marcar e desmarcar'], ['D', 'apagar os marcados'], ['esc q', 'voltar']],
  projetos: [['letras', 'escrevem o caminho'], ['↓', 'vai para a lista'], ['↑', 'no primeiro item, volta ao campo'], ['enter', 'abrir'], ['esc', 'voltar']],
  configurações: [['↑↓', 'escolher'], ['enter', 'abrir a seção ou editar o texto'], ['espaço', 'marcar'], ['←→', 'mudar o seletor'], ['tab', 'seções e campos (tela larga)'], ['esc', 'voltar']],
};
const SYMS = '▸ rodando  ◔ preparando  ◌ na fila  ◷ esperando  ↯ interrompido  ↷ pulado  ▢ parado  ✗ erro  ✓ pronto';

export class HelpView implements View {
  name = 'ajuda';
  top = 0;
  constructor(private of: string) {}
  private body(W: number): Line[] {
    const row = (k: string, d: string): Seg[] => [seg('   '), seg((k + ' '.repeat(9)).slice(0, 9), 'accent2'), seg(d)];
    const out: Line[] = [];
    if (this.of !== 'monitor') {
      out.push(line([seg(' '), seg('Teclas desta tela', 'fg', { bold: true })]));
      for (const [k, d] of SCREEN_KEYS[this.of] ?? []) out.push(line(row(k, d)));
    } else if (W >= 100) {
      const half = Math.floor(W / 2) - 4;
      out.push(line([seg(' '), seg(('Agente escolhido' + ' '.repeat(half)).slice(0, half + 3), 'fg', { bold: true }), seg('Monitor', 'fg', { bold: true })]));
      for (let i = 0; i < Math.max(MONITOR_A.length, MONITOR_B.length); i++) {
        const a = MONITOR_A[i] ? row(...MONITOR_A[i]) : [];
        const pad = half + 4 - a.reduce((n, s) => n + width(s.t), 0);
        out.push(line([...a, seg(' '.repeat(Math.max(1, pad))), ...(MONITOR_B[i] ? row(...MONITOR_B[i]).slice(1) : [])]));
      }
      out.push(blank());
    } else {
      out.push(line([seg(' '), seg('Agente escolhido', 'fg', { bold: true })]), ...MONITOR_A.map((r) => line(row(...r))));
      out.push(line([seg(' '), seg('Monitor', 'fg', { bold: true })]), ...MONITOR_B.map((r) => line(row(...r))));
    }
    out.push(line([seg(' '), seg('Símbolos', 'fg', { bold: true })]));
    // Quebra só entre pares (símbolo e rótulo ficam juntos).
    for (const l of wrap(SYMS.replace(/(\S) (?=\S)/g, '$1\u00a0'), W - 4)) out.push(line([seg('   ' + l.replace(/\u00a0/g, ' '))]));
    out.push(...para('Em qualquer tela: ? ajuda, a aprovações, esc ou q voltam, ctrl+c pede para sair.', W, 'muted'));
    return out;
  }
  render(app: App, W: number, H: number): Line[] {
    const body = this.body(W);
    const win = windowed(body, this.top, H - 2);
    this.top = win.top;
    return frame(app, W, H, [seg('Ajuda', 'accent', { bold: true }), seg('  ' + this.of)], win.lines, [['↑↓', 'rolar'], ['esc', 'fechar']], { help: false });
  }
  key(app: App, k: Key) {
    if (k === '?' || k === 'esc' || k === 'q') return app.pop();
    const t = scrollKey(k, this.top, 10);
    if (t !== undefined) this.top = t;
  }
}

// ---------- quadro ----------

export class BoardView implements View {
  name = 'quadro';
  top = 0;
  state: 'loading' | 'ok' | 'error' = 'loading';
  err = '';
  private started = false;
  private async load(app: App) {
    try {
      app.board = await app.api.board(app.pid);
      this.state = 'ok';
    } catch (e) {
      this.state = 'error';
      this.err = clean(App.why(e));
    }
    app.changed();
  }
  render(app: App, W: number, H: number): Line[] {
    if (!this.started) {
      this.started = true;
      void this.load(app);
    }
    const proj = clean(app.project?.name);
    const msgs = app.board;
    const t = ttl('Quadro', proj, this.state === 'ok' && msgs.length ? plural(msgs.length, 'mensagem', 'mensagens') : '');
    const back: KeyPair[] = [['esc', 'voltar']];
    if (this.state === 'loading') return frame(app, W, H, t, [line([seg(' Carregando o quadro…', 'muted')])], back);
    if (this.state === 'error')
      return frame(app, W, H, t, [line([seg(' '), seg(`✗ Não consegui ler o quadro: ${this.err}.`, 'error')]), line([seg(' Tentando de novo…', 'muted')])], back);
    if (!msgs.length) return frame(app, W, H, t, [...para('Nenhuma mensagem no quadro. Os agentes publicam avisos aqui com board_post.', W)], back);
    const body: Line[] = [];
    for (const m of msgs) {
      const d = new Date(m.at);
      const hh = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const who = `${clean(m.from)} → ${clean(m.to)}`;
      if (W >= 80) body.push(...para(clean(m.text), W, 'fg', 1, [seg(hh + '  ', 'muted'), seg((who + ' '.repeat(18)).slice(0, Math.max(18, who.length)) + ' ', 'accent2')]));
      else body.push(line([seg(' ' + hh + '  ', 'muted'), seg(who, 'accent2')]), ...para(clean(m.text), W, 'fg', 8));
    }
    const room = H - 2;
    const win = windowed(body, this.top, room);
    this.top = win.top;
    const keys: KeyPair[] = [['↑↓', 'rolar'], ...(W >= 80 ? [['PgUp PgDn', 'página'] as KeyPair] : []), ['g', 'início'], ['G', 'fim'], ['esc', 'voltar']];
    return frame(app, W, H, t, win.lines, keys);
  }
  key(app: App, k: Key) {
    if (k === 'esc' || k === 'q') return app.pop();
    const t = scrollKey(k, this.top, 10);
    if (t !== undefined) this.top = t;
  }
}
