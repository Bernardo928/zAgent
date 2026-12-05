// Peças comuns das telas: barra de título, barra de teclas, campo de texto, confirmações em três
// níveis, quebra de texto e formatos brasileiros (docs/design-tui.md, seções 4.7, 4.8, 5.1 e 7).
import type { AgentStatus } from '../../core/types';
import { sanitize } from '../../core/util/sanitize';
import { truncate, width, wrap } from '../../core/util/width';
import { blank, fit, line, seg, segsWidth, spread, type Back, type Key, type Line, type Seg } from './screen';
import type { Role } from './theme';

// ---------- formatos (seção 7.1) ----------

/** `US$ 0,37`. */
export const fmtCost = (usd: number) => 'US$ ' + usd.toFixed(2).replace('.', ',');
/** `1,2k tok`. */
export const fmtTok = (n: number) => (n >= 100 ? (n / 1000).toFixed(1).replace('.', ',') + 'k' : String(n)) + ' tok';
/** `+31.204`: milhar com ponto. */
export const fmtInt = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
/** `m:ss`. */
export function fmtTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
/** Plural simples: `1 ação`, `7 ações`. */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Texto de fora (agente, git): filtrado e numa linha só. */
export const clean = (s: string | undefined) => sanitize(s ?? '').replace(/\s*\n\s*/g, ' ').trim();

// ---------- estados (seção 4.3) ----------

export interface StatusInfo {
  sym: string;
  label: string;
  role: Role;
}

export const STATUS: Record<AgentStatus, StatusInfo> = {
  running: { sym: '▸', label: 'RODANDO', role: 'running' },
  preparing: { sym: '◔', label: 'PREPARANDO', role: 'preparing' },
  queued: { sym: '◌', label: 'NA FILA', role: 'queued' },
  waiting: { sym: '◷', label: 'ESPERANDO', role: 'waiting' },
  interrupted: { sym: '↯', label: 'INTERROMPIDO', role: 'interrupted' },
  skipped: { sym: '↷', label: 'PULADO', role: 'skipped' },
  stopped: { sym: '▢', label: 'PARADO', role: 'stopped' },
  failed: { sym: '✗', label: 'ERRO', role: 'error' },
  done: { sym: '✓', label: 'PRONTO', role: 'done' },
};

// ---------- barras ----------

/** Barra de título (fundo `surface`), com 1 coluna de margem de cada lado. */
export function titleBar(left: Seg[], right: Seg[], W: number): Line {
  const inner = spread(left, right, Math.max(0, W - 2));
  return line([seg(' '), ...inner.segs, seg(' ')], 'surface');
}

export type KeyPair = [key: string, desc: string];

/** Mensagem curta (flash) e o papel pelo símbolo do começo. */
export const flashRole = (t: string): Role => (t.startsWith('✓') ? 'ok' : t.startsWith('✗') ? 'error' : t.startsWith('!') ? 'warn' : 'fg');

/**
 * Barra de teclas (seção 4.7): os pares que couberem, na ordem dada, e `? ajuda` à direita.
 * Um flash substitui a barra.
 */
export function keyBar(pairs: KeyPair[], W: number, opts: { help?: boolean; flash?: string } = {}): Line {
  const inner = Math.max(0, W - 2);
  if (opts.flash) return line([seg(' '), seg(truncate(opts.flash, inner), flashRole(opts.flash))], 'surface');
  const right: Seg[] = opts.help === false ? [] : [seg('?', 'accent2'), seg(' ajuda')];
  const room = inner - segsWidth(right) - (right.length ? 2 : 0);
  // `esc` (voltar, cancelar) nunca sai da barra: o espaço dele fica reservado antes das dicas opcionais.
  const w = ([k, d]: KeyPair) => width(k) + 1 + width(d) + 2;
  let reserved = pairs.filter(([k]) => k === 'esc').reduce((n, p) => n + w(p), 0);
  const left: Seg[] = [];
  for (const p of pairs) {
    const must = p[0] === 'esc';
    if (must) reserved -= w(p);
    const add = [...(left.length ? [seg('  ')] : []), seg(p[0], 'accent2'), seg(' ' + p[1])];
    if (segsWidth(left) + segsWidth(add) + reserved > room) continue;
    left.push(...add);
  }
  return titleBar(left, right, W);
}

/** Texto quebrado na largura, com recuo e papel; a primeira linha pode ter outro recuo. */
export function para(text: string, W: number, role: Role = 'fg', ind = 1, first?: Seg[]): Line[] {
  const fw = first ? segsWidth(first) : 0;
  const out: Line[] = [];
  const lines = wrap(text, Math.max(1, W - ind - 1 - fw));
  lines.forEach((l, i) => {
    if (i === 0) out.push(line([seg(' '.repeat(ind)), ...(first ?? []), seg(l, role)]));
    else out.push(line([seg(' '.repeat(ind + fw)), seg(l, role)]));
  });
  return out;
}

/** `rótulo  valor` com o rótulo em `muted`, valor quebrado alinhado depois do rótulo. */
export function kv(label: string, value: string, W: number, labelW: number, ind = 2, role: Role = 'fg'): Line[] {
  return para(value, W, role, ind, [seg((label + ' '.repeat(labelW)).slice(0, labelW), 'muted')]);
}

/** Corta a lista de linhas na altura, com `↓ mais N abaixo` se sobrar. */
export function clip(lines: Line[], h: number): Line[] {
  if (lines.length <= h) return lines;
  return [...lines.slice(0, Math.max(0, h - 1)), line([seg(' '), seg(`↓ mais ${lines.length - h + 1} abaixo`, 'muted')])];
}

/**
 * Janela de rolagem: `room` linhas a partir de `top`, com `↑ mais N acima` e `↓ mais N abaixo` quando
 * há linhas fora (nada some sem aviso). Devolve as linhas e o `top` corrigido.
 */
export function windowed(lines: Line[], top: number, room: number): { lines: Line[]; top: number } {
  if (lines.length <= room) return { lines, top: 0 };
  const more = (t: string) => line([seg(' '), seg(t, 'muted')]);
  top = Math.max(0, Math.min(top, lines.length - room + 1));
  const up = top > 0;
  let n = room - (up ? 1 : 0);
  const down = top + n < lines.length;
  if (down) n--;
  const out = lines.slice(top, top + n);
  return { lines: [...(up ? [more(`↑ mais ${top} acima`)] : []), ...out, ...(down ? [more(`↓ mais ${lines.length - top - n} abaixo`)] : [])], top };
}

/** Completa até `h` linhas com linhas vazias. */
export function fill(lines: Line[], h: number, back?: Back): Line[] {
  const out = lines.slice(0, h);
  while (out.length < h) out.push(blank(back));
  return out;
}

// ---------- campo de texto (seção 4.8) ----------

const NAMED = new Set(['up', 'down', 'tab', 'pageup', 'pagedown', 'delete', 'insert', 'shift-tab']);

export class TextField {
  value: string;
  cur: number;
  constructor(initial = '') {
    this.value = initial;
    this.cur = [...initial].length;
  }
  private get chars() {
    return [...this.value];
  }
  /** Trata a tecla; devolve 'enter', 'esc' ou null (tecla consumida pelo campo). */
  key(k: Key): 'enter' | 'esc' | null {
    const c = this.chars;
    if (k === 'enter') return 'enter';
    if (k === 'esc' || k === 'ctrl-c') return 'esc';
    if (k === 'backspace') {
      if (this.cur > 0) {
        c.splice(this.cur - 1, 1);
        this.cur--;
      }
    } else if (k === 'ctrl-u') {
      c.length = 0;
      this.cur = 0;
    } else if (k === 'left') this.cur = Math.max(0, this.cur - 1);
    else if (k === 'right') this.cur = Math.min(c.length, this.cur + 1);
    else if (k === 'home' || k === 'ctrl-a') this.cur = 0;
    else if (k === 'end' || k === 'ctrl-e') this.cur = c.length;
    else if (k === 'space') {
      c.splice(this.cur, 0, ' ');
      this.cur++;
    } else if (k && !k.startsWith('ctrl-') && !NAMED.has(k)) {
      // Texto colado: quebra de linha vira espaço; controles somem.
      const t = [...k.replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '')];
      c.splice(this.cur, 0, ...t);
      this.cur += t.length;
    }
    this.value = c.join('');
    return null;
  }
  /** `> texto` com o cursor (célula em inverso); texto longo rola para a esquerda com `…`. */
  render(W: number, back?: Back): Line {
    const room = Math.max(4, W - 4);
    const c = this.chars;
    let start = 0;
    while (width(c.slice(start, this.cur).join('')) > room - 2) start++;
    const pre = (start ? '…' : '') + c.slice(start, this.cur).join('');
    const at = c[this.cur] ?? ' ';
    const post = c.slice(this.cur + 1).join('');
    const segs = fit([seg(' > ', 'accent'), seg(pre), seg(at, 'fg', { inv: true }), seg(post)], W);
    return line(segs, back);
  }
}

// ---------- confirmações (seção 5.1) ----------

export type ConfirmResult = 'yes' | 'no' | null;

/**
 * Confirmação em três níveis: 1 = `enter`; 2 = `s`/`y` (enter só dá a dica); 3 = digitar a palavra.
 * Nos níveis 2 e 3, as teclas dos primeiros 300 ms são ignoradas.
 */
export class Confirm {
  field?: TextField;
  hint = '';
  constructor(
    public level: 1 | 2 | 3,
    public word = '',
    public openedAt = Date.now(),
  ) {
    if (level === 3) this.field = new TextField();
  }
  key(k: Key, now = Date.now()): ConfirmResult {
    if (k === 'esc' || k === 'ctrl-c') return 'no';
    if (this.level > 1 && now - this.openedAt < 300) return null;
    if (this.level === 1) return k === 'enter' ? 'yes' : null;
    if (this.level === 2) {
      if (k === 's' || k === 'y') return 'yes';
      if (k === 'n') return 'no';
      if (k === 'enter') this.hint = 'Tecle s para confirmar ou n para cancelar.';
      return null;
    }
    const r = this.field!.key(k);
    if (r === 'esc') return 'no';
    if (r === 'enter') {
      if (this.field!.value.trim().toLowerCase() === this.word.toLowerCase()) return 'yes';
      this.hint = `Digite ${this.word} para confirmar.`;
    }
    return null;
  }
}
