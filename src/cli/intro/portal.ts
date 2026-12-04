// Portal: estado, teclas e desenho, sem terminal (o laço com o terminal fica em ../intro.ts).
// docs/design-tui.md, seção 3.
import { wrap } from '../../core/util/width';
import { blank, center, indent, line, renderLine, seg, spread, type Ctx, type Key, type Line, type Seg } from '../tui/screen';
import { getTheme, THEME_NAMES, themeName, type ThemeName } from '../tui/theme';
import { artRow, clamp } from './art';

export type MainAgent = 'claude' | 'opencode';

export const AGENTS: Array<{ id: MainAgent; label: string; bin: string; install: string }> = [
  { id: 'claude', label: 'Claude Code', bin: 'claude', install: 'npm install -g @anthropic-ai/claude-code' },
  { id: 'opencode', label: 'OpenCode', bin: 'opencode', install: 'npm install -g opencode-ai' },
];

export const INTRO_MS = 2300;
export const MOVE_MS = 450;
/** `enter` ignorado depois de uma tecla pular a animação (seção 3.1, item 3). */
export const ENTER_GUARD_MS = 150;
const BLOCK = 44;

export interface PortalOptions {
  /** Agentes ativos (`agents.enabled`); vazio = os dois. */
  enabled?: MainAgent[];
  /** `agents.defaultMain`: o item escolhido ao abrir e a etiqueta `padrão`. */
  defaultAgent?: MainAgent;
  /** Se o comando de cada agente está no PATH. */
  available: Record<MainAgent, boolean>;
  /** `ui.theme`. */
  theme?: string;
  /** Sem animação: o menu aparece direto (`ui.intro` desligado ou `--no-intro`). */
  skipAnimation?: boolean;
}

type Item = { kind: 'agent'; agent: MainAgent } | { kind: 'gap' } | { kind: 'theme' } | { kind: 'settings' };

export interface PortalModel {
  opts: PortalOptions;
  items: Item[];
  sel: number;
  /** 'anim' = abertura; 'menu'; 'themes' = Cor do portal. */
  view: 'anim' | 'menu' | 'themes';
  start: number;
  /** Quando o menu apareceu; `slide` = apareceu com o deslize (animação acabou sozinha). */
  menuAt: number;
  slide: boolean;
  /** Agente que já mostrou o aviso de não instalado: o segundo `enter` abre assim mesmo. */
  warned: MainAgent | null;
  theme: ThemeName;
  /** Tema escolhido na tela Cor do portal (prévia ao vivo). */
  themeSel: number;
}

/** Resultado de uma tecla: nada, abrir agente, abrir configurações, gravar tema ou sair. */
export type PortalAction =
  | { type: 'none' }
  | { type: 'open'; agent: MainAgent }
  | { type: 'settings' }
  | { type: 'theme'; theme: ThemeName }
  | { type: 'quit' };

export function newPortal(opts: PortalOptions, now = Date.now()): PortalModel {
  const enabled = AGENTS.filter((a) => !opts.enabled?.length || opts.enabled.includes(a.id)).map((a) => a.id);
  const items: Item[] = [...enabled.map((agent) => ({ kind: 'agent' as const, agent })), { kind: 'gap' }, { kind: 'theme' }, { kind: 'settings' }];
  const sel = Math.max(0, items.findIndex((i) => i.kind === 'agent' && i.agent === opts.defaultAgent));
  const theme = themeName(opts.theme);
  return {
    opts, items, sel, start: now, theme,
    view: opts.skipAnimation ? 'menu' : 'anim',
    menuAt: opts.skipAnimation ? now - ENTER_GUARD_MS : 0,
    slide: false,
    warned: null,
    themeSel: THEME_NAMES.indexOf(theme),
  };
}

/** Avança a abertura: terminada sozinha, o menu entra com o deslize. */
export function tick(m: PortalModel, now = Date.now()): void {
  if (m.view === 'anim' && now - m.start >= INTRO_MS) {
    m.view = 'menu';
    m.menuAt = m.start + INTRO_MS;
    m.slide = true;
  }
}

/** Tema em uso na tela: na Cor do portal, o da prévia. */
export const shownTheme = (m: PortalModel): ThemeName => (m.view === 'themes' ? THEME_NAMES[m.themeSel] : m.theme);

export function portalKey(m: PortalModel, k: Key, now = Date.now()): PortalAction {
  const none = { type: 'none' } as const;
  if (k === 'ctrl-c') return { type: 'quit' };
  tick(m, now);
  if (m.view === 'anim') {
    if (k === 'q') return { type: 'quit' };
    // Qualquer tecla mostra o menu na hora, sem deslize; enter fica ignorado por 150 ms.
    m.view = 'menu';
    m.menuAt = now;
    m.slide = false;
    return none;
  }
  if (m.view === 'themes') {
    if (k === 'up' || k === 'k') m.themeSel = (m.themeSel + THEME_NAMES.length - 1) % THEME_NAMES.length;
    else if (k === 'down' || k === 'j') m.themeSel = (m.themeSel + 1) % THEME_NAMES.length;
    else if (k === 'esc' || k === 'q') {
      m.themeSel = THEME_NAMES.indexOf(m.theme);
      m.view = 'menu';
    } else if (k === 'enter') {
      m.theme = THEME_NAMES[m.themeSel];
      m.view = 'menu';
      return { type: 'theme', theme: m.theme };
    }
    return none;
  }
  if (k === 'esc' || k === 'q') return { type: 'quit' };
  const move = (d: number) => {
    do m.sel = (m.sel + d + m.items.length) % m.items.length;
    while (m.items[m.sel].kind === 'gap');
    m.warned = null;
  };
  if (k === 'up' || k === 'k') move(-1);
  else if (k === 'down' || k === 'j') move(1);
  else if (k === 'enter') {
    // Com o deslize, enter vale quando o menu para; depois de pular, espera 150 ms.
    const ready = m.slide ? now - m.menuAt >= MOVE_MS : now - m.menuAt >= ENTER_GUARD_MS;
    if (!ready) return none;
    const it = m.items[m.sel];
    if (it.kind === 'theme') {
      m.view = 'themes';
      m.themeSel = THEME_NAMES.indexOf(m.theme);
    } else if (it.kind === 'settings') return { type: 'settings' };
    else if (it.kind === 'agent') {
      // A detecção pode errar (PATH diferente no proot): avisa uma vez, o segundo enter abre.
      if (!m.opts.available[it.agent] && m.warned !== it.agent) m.warned = it.agent;
      else return { type: 'open', agent: it.agent };
    }
  }
  return none;
}

const agentInfo = (id: MainAgent) => AGENTS.find((a) => a.id === id)!;

/** As linhas do menu (sem a arte), centralizadas num bloco de 44 colunas. */
function menuLines(m: PortalModel, W: number): Line[] {
  const bw = Math.min(BLOCK, W);
  const left = Math.max(0, Math.floor((W - bw) / 2));
  const out: Line[] = [blank(), center([seg('Qual agente abrir?', 'fg', { bold: true })], W), blank()];
  m.items.forEach((it, i) => {
    if (it.kind === 'gap') return out.push(blank());
    const on = i === m.sel;
    const head: Seg[] = [on ? seg('❯ ', 'accent') : seg('  ')];
    let label = '';
    let tag: Seg[] = [];
    if (it.kind === 'agent') {
      label = agentInfo(it.agent).label;
      const t = !m.opts.available[it.agent] ? 'não instalado' : it.agent === m.opts.defaultAgent ? 'padrão' : '';
      if (t) tag = [seg(t, 'muted')];
    } else if (it.kind === 'theme') {
      label = 'Cor do portal';
      tag = [seg(getTheme(m.theme).label, 'muted')];
    } else label = 'Configurações';
    head.push(on ? seg(label, 'accent', { bold: true }) : seg(label));
    const row = spread(head, tag, bw);
    out.push(indent(left, row.segs));
  });
  out.push(blank());
  if (m.warned) {
    const a = agentInfo(m.warned);
    for (const l of wrap(`Não achei o ${a.label}. Instale com:`, bw)) out.push(indent(left, [seg(l, 'warn')]));
    out.push(indent(left, [seg(a.install)]));
    for (const l of wrap('Enter de novo tenta abrir mesmo assim.', bw)) out.push(indent(left, [seg(l, 'warn')]));
    out.push(blank());
  }
  out.push(center(hint([['↑↓', 'escolher'], ['enter', 'abrir'], ['q', 'sair']]), W));
  return out;
}

/** Dica de teclas: a tecla em `accent2`, o texto em `muted`, três espaços entre pares. */
export function hint(pairs: Array<[string, string]>): Seg[] {
  const out: Seg[] = [];
  pairs.forEach(([k, t], i) => out.push(...(i ? [seg('   ', 'muted')] : []), seg(k, 'accent2'), seg(' ' + t, 'muted')));
  return out;
}

/** A caixa "Prévia" da Cor do portal: cabeçalho, três cards, uma aprovação e a barra de abas. */
function previewBox(w: number): Line[] {
  const inner = w - 4;
  const row = (segs: Seg[], right: Seg[] = [], back?: 'surface'): Line => {
    const body = spread(segs, right, inner, back);
    return line([seg('│ ', 'border'), ...body.segs, seg(' │', 'border')]);
  };
  const title = ' Prévia ';
  return [
    line([seg('┌' + title + '─'.repeat(Math.max(0, w - 2 - title.length)) + '┐', 'border')]),
    row([seg('z', 'accent', { bold: true }), seg('  zagent  '), seg('▸1', 'running'), seg(' '), seg('✗1', 'error'), seg(' '), seg('✓1', 'done')], [seg('! 1 aprovação', 'warn')]),
    row([seg('▸ ', 'running'), seg('api  '), seg('RODANDO', 'running'), seg('  2:14', 'muted')]),
    row([seg('✓ ', 'done'), seg('front  '), seg('PRONTO', 'done'), seg('  6:40', 'muted')]),
    row([seg('✗ ', 'error'), seg('docs  '), seg('ERRO', 'error'), seg('  0:52', 'muted')]),
    row([seg('! PERIGOSO', 'danger'), seg('  git push origin zagent/api')]),
    row([seg('z', 'accent', { bold: true }), seg('  Agentes  ', 'muted'), seg('zagent ▸1 ', 'fg', { bold: true }), seg('!1', 'warn'), seg('  site', 'muted')], [seg('!1', 'warn')]),
    line([seg('└' + '─'.repeat(Math.max(0, w - 2)) + '┘', 'border')]),
  ];
}

function themeLines(m: PortalModel, W: number, level: number): { list: Line[]; box: Line[]; note: Line[] } {
  const list: Line[] = [];
  THEME_NAMES.forEach((n, i) => {
    const t = getTheme(n);
    const on = i === m.themeSel;
    const name = (t.label + ' '.repeat(16)).slice(0, 16);
    list.push(line([on ? seg('❯ ', 'accent') : seg('  '), on ? seg(name, 'accent', { bold: true }) : seg(name), seg(t.desc, on ? 'fg' : 'muted')]));
  });
  const note =
    level === 1 ? 'Neste terminal (16 cores) os temas mudam pouco.' : level === 0 ? 'Sem cor (NO_COLOR): o tema vale quando houver cor.' : '';
  return { list, box: previewBox(Math.min(56, W - 4)), note: note ? wrap(note, W - 4).map((l) => center([seg(l, 'muted')], W)) : [] };
}

/** Linhas pintadas do portal (W × H) no instante `now`. */
export function renderPortal(m: PortalModel, ctx: Ctx, W: number, H: number, now = Date.now()): string[] {
  tick(m, now);
  const c: Ctx = { theme: getTheme(shownTheme(m)), level: ctx.level };
  const t = (now - m.start) / 1000;
  const showArt = W >= 46 && H >= 18;
  let body: Line[];
  let artH = 0;

  if (m.view === 'anim') {
    body = [];
    const tip = center(hint([['qualquer tecla', 'mostra o menu'], ['q', 'sai']]).map((s) => (s.r === 'accent2' ? { ...s, r: 'muted' as const } : s)), W);
    const cx = W / 2;
    const cy = H / 2 - 1;
    const R0 = Math.min(H * 0.36, (W / 2.1) * 0.4);
    const R = R0 * easeOutBack(clamp(t / 0.9));
    const rows: string[] = [];
    for (let y = 0; y < H; y++) rows.push(renderLine(c, { segs: [], raw: artRow(y, W, t, cx, cy, R, c.theme, c.level) }, W));
    // Nome no centro e a dica embaixo.
    const ty = Math.round(cy + R + 1.5);
    if (t > 1 && ty >= 0 && ty < H - 1) rows[ty] = renderLine(c, center([seg('z A g e n t', 'fg', { bold: true })], W), W);
    rows[H - 1] = renderLine(c, tip, W);
    return rows;
  }

  if (m.view === 'themes') {
    const { list, box, note } = themeLines(m, W, c.level);
    const title = [seg('Cor do portal', 'accent', { bold: true })];
    const sub = 'Vale para o portal, o monitor e as bordas do tmux.';
    const foot = center(hint([['↑↓', 'ver'], ['enter', 'usar'], ['esc', 'voltar']]), W);
    if (W >= 108) {
      // Lado a lado: lista à esquerda, prévia à direita (110 colunas).
      const lw = 46;
      const left: Line[] = [indent(4, title), indent(4, [seg('Vale para o portal, o monitor', 'muted')]), indent(4, [seg('e as bordas do tmux.', 'muted')]), blank(), ...list.map((l) => indent(4, l.segs))];
      const n = Math.max(left.length + 1, box.length);
      body = [];
      for (let i = 0; i < n; i++) {
        const b = i - 0;
        const l = i === 0 ? blank() : left[i - 1] ?? blank();
        const lseg = spread(l.segs, [], lw);
        const bseg = box[b] ? box[b].segs : [seg(' '.repeat(56))];
        body.push(line([...lseg.segs, seg('    '), ...bseg]));
      }
      body.push(...note, blank(), foot);
    } else {
      const bw = Math.min(BLOCK, W);
      const left = Math.max(0, Math.floor((W - bw) / 2));
      body = [
        blank(), center(title, W), ...wrap(sub, W - 2).map((s) => center([seg(s, 'muted')], W)), blank(),
        ...list.map((l) => indent(left, l.segs)), blank(),
        ...box.map((l) => indent(Math.floor((W - (Math.min(56, W - 4))) / 2), l.segs)),
        ...note, blank(), foot,
      ];
    }
  } else body = menuLines(m, W);

  if (!showArt || body.length >= H) {
    const lines = body.slice(-H);
    while (lines.length < H) lines.unshift(blank());
    return lines.map((l) => renderLine(c, l, W));
  }
  artH = H - body.length;
  // Com o deslize, o portal desce do centro para o espaço de cima e o menu aparece.
  const k = m.view === 'menu' && m.slide ? easeInOut(clamp((now - m.menuAt) / MOVE_MS)) : 1;
  const big = { cy: H / 2 - 1, R: Math.min(H * 0.36, (W / 2.1) * 0.4) };
  const small = { cy: artH / 2, R: Math.max(1.2, Math.min(artH * 0.4, (W / 2.1) * 0.4)) };
  const cy = big.cy + (small.cy - big.cy) * k;
  const R = big.R + (small.R - big.R) * k;
  const rows: string[] = [];
  for (let y = 0; y < H; y++) {
    const bi = y - artH;
    if (bi >= 0 && k > 0.05) rows.push(renderLine(c, body[bi], W));
    else rows.push(renderLine(c, { segs: [], raw: artRow(y, W, t, W / 2, cy, R, c.theme, c.level) }, W));
  }
  return rows;
}

const easeOutBack = (x: number) => 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2);
const easeInOut = (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2);

/** Itens do modo linha (`TERM=dumb`, seção 3.6). */
export function lineModeText(m: PortalModel): string {
  const agents = lineModeAgents(m);
  const rows = agents.map((a, i) => {
    const tag = !m.opts.available[a] ? ' (não instalado)' : a === m.opts.defaultAgent ? ' (padrão)' : '';
    return `  ${i + 1}. ${agentInfo(a).label}${tag}`;
  });
  rows.push(`  ${agents.length + 1}. Configurações (precisa de um terminal completo)`);
  return ['zAgent', 'Qual agente abrir?', ...rows].join('\n') + '\n';
}

/** Agentes do modo linha, na ordem da lista (o padrão primeiro: `enter` sozinho abre o 1). */
export function lineModeAgents(m: PortalModel): MainAgent[] {
  const list = m.items.flatMap((i) => (i.kind === 'agent' ? [i.agent] : []));
  return list.sort((a, b) => Number(b === m.opts.defaultAgent) - Number(a === m.opts.defaultAgent));
}
