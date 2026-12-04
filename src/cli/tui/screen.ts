// Base de tela da TUI: linhas feitas de pedaços com papel de cor, sempre com a largura exata
// da tela, e o desenho no terminal por diferença (docs/design-tui.md, seção 2.6).
import { emitKeypressEvents } from 'node:readline';
import { truncate, width } from '../../core/util/width';
import { paint, sgr, type ColorLevel, type Style } from './color';
import { getTheme, roleStyle, type Role, type Theme } from './theme';

/** Pedaço de texto com papel de cor. `inv` = selo invertido (texto na cor do fundo sobre a do papel). */
export interface Seg {
  t: string;
  r: Role;
  bold?: boolean;
  under?: boolean;
  inv?: boolean;
}

/** Fundo de uma linha inteira. */
export type Back = 'bg' | 'surface' | 'selection';

export interface Line {
  segs: Seg[];
  back?: Back;
  /** Texto já pintado (arte do portal), com a largura exata da tela. Ignora `segs`. */
  raw?: string;
}

export interface Ctx {
  theme: Theme;
  level: ColorLevel;
  /** Modo ASCII (seção 8.5): todo símbolo vira o equivalente ASCII, com a mesma largura. */
  ascii?: boolean;
}

export const ctxOf = (themeName: string | undefined, level: ColorLevel, ascii = false): Ctx => ({ theme: getTheme(themeName), level, ascii });

/** Modo ASCII: liga com TERM=dumb ou locale sem UTF-8. */
export function detectAscii(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TERM === 'dumb') return true;
  const loc = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
  return !!loc && !/utf-?8/i.test(loc);
}

// Tabela da seção 8.5: cada símbolo e o ASCII de 1 coluna.
const ASCII: Record<string, string> = {
  '▸': '*', '◔': '+', '◌': '.', '◷': ':', '↯': '/', '↷': '-', '▢': '=', '✗': 'x', '✓': 'v', '❯': '>', '↳': '>',
  '‹': '<', '›': '>', '✦': '*', '…': '~', '↑': 'k', '↓': 'j', '←': 'h', '→': 'l',
  '─': '-', '━': '-', '│': '|', '┌': '+', '┐': '+', '└': '+', '┘': '+', '┤': '+', '┬': '+',
};
const ASCII_RE = new RegExp(`[${Object.keys(ASCII).join('')}]`, 'g');
export const toAscii = (s: string) => s.replace(ASCII_RE, (c) => ASCII[c]);

// Atalhos para montar linhas.
export const seg = (t: string, r: Role = 'fg', o: Omit<Seg, 't' | 'r'> = {}): Seg => ({ t, r, ...o });
export const line = (segs: Seg[] | Seg, back?: Back): Line => ({ segs: Array.isArray(segs) ? segs : [segs], back });
export const blank = (back?: Back): Line => ({ segs: [], back });
export const segsWidth = (segs: Seg[]) => segs.reduce((n, s) => n + width(s.t), 0);
export const plainOf = (l: Line) => l.segs.map((s) => s.t).join('');

/** Corta os pedaços para caber em `cols` colunas, com `…` no fim do último que coube. */
export function fit(segs: Seg[], cols: number): Seg[] {
  const out: Seg[] = [];
  let w = 0;
  for (const s of segs) {
    const n = width(s.t);
    if (w + n <= cols) {
      out.push(s);
      w += n;
      continue;
    }
    if (cols - w > 0) out.push({ ...s, t: truncate(s.t, cols - w) });
    break;
  }
  return out;
}

/** Esquerda e direita na mesma linha; a esquerda é cortada se faltar espaço. */
export function spread(left: Seg[], right: Seg[], cols: number, back?: Back): Line {
  const rw = segsWidth(right);
  if (rw >= cols) return line(fit(right, cols), back);
  const l = fit(left, Math.max(0, cols - rw - (rw ? 1 : 0)));
  return line([...l, seg(' '.repeat(cols - segsWidth(l) - rw)), ...right], back);
}

/** Centraliza os pedaços em `cols` colunas. */
export function center(segs: Seg[], cols: number, back?: Back): Line {
  const f = fit(segs, cols);
  const pad = Math.floor((cols - segsWidth(f)) / 2);
  return line([seg(' '.repeat(Math.max(0, pad))), ...f], back);
}

/** Recua os pedaços `n` colunas. */
export const indent = (n: number, segs: Seg[], back?: Back): Line => line([seg(' '.repeat(Math.max(0, n))), ...segs], back);

const segStyle = (ctx: Ctx, s: Seg): Style => {
  const st = roleStyle(ctx.theme, ctx.level, s.r);
  return { ...st, bold: st.bold || s.bold, underline: s.under, inverse: st.inverse || s.inv };
};

/**
 * A linha pintada com exatamente `cols` colunas: o fundo da linha fica aberto do começo ao fim,
 * cada pedaço só troca a letra, e a linha termina com reset.
 */
export function renderLine(ctx: Ctx, l: Line, cols: number): string {
  const backSt = roleStyle(ctx.theme, ctx.level, l.back ?? 'bg');
  const open = sgr(backSt, ctx.level);
  if (l.raw !== undefined) return open + l.raw + '\x1b[0m';
  const segs = fit(l.segs, cols);
  let out = open;
  for (const s of segs) {
    const p = paint(segStyle(ctx, s), ctx.level);
    out += p(ctx.ascii ? toAscii(s.t) : s.t);
    // Fechar um pedaço pode desligar o negrito ou o inverso do fundo da linha (níveis 0 e 1): reabre.
    if (open && ctx.level < 2) out += open;
  }
  out += ' '.repeat(Math.max(0, cols - segsWidth(segs)));
  return out + '\x1b[0m';
}

export function renderLines(ctx: Ctx, lines: Line[], cols: number, rows: number): string[] {
  const out = lines.slice(0, rows).map((l) => renderLine(ctx, l, cols));
  while (out.length < rows) out.push(renderLine(ctx, blank(), cols));
  return out;
}

/** O texto visível de linhas renderizadas (para testes e capturas). */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/** Tecla normalizada: 'up', 'down', 'left', 'right', 'enter', 'esc', 'tab', 'backspace', 'space', 'ctrl-c', 'ctrl-u' ou o caractere. */
export type Key = string;

export function keyOf(str: string | undefined, key: { name?: string; ctrl?: boolean; shift?: boolean; sequence?: string } = {}): Key {
  const n = key.name;
  if (key.ctrl && n) return `ctrl-${n}`;
  if (n === 'return' || n === 'enter') return 'enter';
  if (n === 'escape') return 'esc';
  if (n === 'tab' && key.shift) return 'shift-tab';
  if (n === 'up' || n === 'down' || n === 'left' || n === 'right' || n === 'tab' || n === 'backspace' || n === 'pageup' || n === 'pagedown' || n === 'home' || n === 'end') return n;
  if (n === 'space') return 'space';
  if (str && str.length >= 1) return str;
  return n ?? '';
}

/**
 * Terminal em tela cheia: tela alternativa, cursor escondido, sem quebra automática de linha,
 * desenho por diferença (só as linhas que mudaram) e restauração garantida na saída.
 */
export class Screen {
  private prev: string[] = [];
  private keyHandler?: (str: string | undefined, key: { name?: string; ctrl?: boolean }) => void;
  private closed = false;
  constructor(
    private out: NodeJS.WriteStream = process.stdout,
    private input: NodeJS.ReadStream = process.stdin,
  ) {}

  get cols() {
    return Math.max(1, this.out.columns || 80);
  }
  get rows() {
    return Math.max(1, this.out.rows || 24);
  }

  open(onKey: (k: Key) => void, onResize: () => void): void {
    this.out.write('\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J');
    emitKeypressEvents(this.input);
    if (this.input.isTTY) this.input.setRawMode(true);
    this.input.resume();
    this.keyHandler = (str, key) => {
      // esc seguido de uma tecla em menos de 500 ms chega como meta+tecla: vira as duas teclas.
      const sq = (key as { sequence?: string }).sequence;
      if ((key as { meta?: boolean }).meta && sq?.length === 2 && sq[0] === '\x1b' && sq[1] !== '[' && sq[1] !== 'O') {
        onKey('esc');
        return onKey(keyOf(sq[1], { name: sq[1] === '\r' ? 'return' : undefined }));
      }
      onKey(keyOf(str, key));
    };
    this.input.on('keypress', this.keyHandler);
    this.out.on('resize', () => {
      this.prev = [];
      onResize();
    });
    process.once('exit', () => this.close());
  }

  /** Desenha as linhas (já renderizadas); só reescreve as que mudaram. `cursor` = linha do foco. */
  draw(lines: string[], cursor = 0): void {
    let buf = '\x1b[?2026h';
    lines.forEach((l, i) => {
      if (this.prev[i] !== l) buf += `\x1b[${i + 1};1H` + l;
    });
    for (let i = lines.length; i < this.prev.length; i++) buf += `\x1b[${i + 1};1H\x1b[0m\x1b[2K`;
    buf += `\x1b[${cursor + 1};1H\x1b[?2026l`;
    this.prev = lines;
    this.out.write(buf);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.keyHandler) this.input.off('keypress', this.keyHandler);
    if (this.input.isTTY) this.input.setRawMode(false);
    this.input.pause();
    this.out.write('\x1b[0m\x1b[?7h\x1b[2J\x1b[H\x1b[?25h\x1b[?1049l');
  }
}
