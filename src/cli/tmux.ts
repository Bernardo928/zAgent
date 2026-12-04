// Abas do tmux (tmux ≥ 3.2), comandadas pelo processo do hub. Veja docs/design-tui.md, seções 2.7 e 6.
//   largo:    uma janela por projeto (principal à esquerda, shell embaixo dele, monitor do projeto à direita)
//   estreito: uma janela Trabalho·<proj> por projeto (principal em cima, shell embaixo) + uma janela Agentes, a última
import { spawnSync } from 'node:child_process';
import type { ApprovalView, ProjectView } from '../core/hub/api';
import { sanitize } from '../core/util/sanitize';
import { truncate, width } from '../core/util/width';
import type { ColorLevel } from './tui/color';
import { getTheme, tmuxColors } from './tui/theme';

/** Aspas de shell (o tmux roda o comando do painel pelo shell). */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Versão do tmux instalado (ex.: 3.4), ou null. */
export function tmuxVersion(): number | null {
  const r = spawnSync('tmux', ['-V'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const m = /(\d+)\.(\d+)/.exec(r.stdout);
  return m ? Number(m[1]) + Number(m[2]) / 10 : null;
}

export const tmux = (...args: string[]) => spawnSync('tmux', ['-u', ...args], { encoding: 'utf8' });
const out = (r: ReturnType<typeof tmux>) => r.stdout.trim();

/** Nome de pasta numa linha só, sem escapes nem controles. */
const oneLine = (s: string) => sanitize(s).replace(/\s+/g, ' ').trim() || '?';

/** Texto vindo do projeto (nome da pasta) para o tmux: filtrado e com `#` escapado (formato do tmux). */
export const tmuxText = (s: string) => oneLine(s).replace(/#/g, '##');

/** Rótulo da aba: até 8 colunas; maior vira 7 colunas + "…". */
export function tabLabel(name: string, taken: Set<string>): string {
  let label = width(name) <= 8 ? name : truncate(name, 8);
  for (let n = 2; taken.has(label); n++) label = `${truncate(name, 6, '')}·${n}`;
  taken.add(label);
  return label;
}

export interface TmuxUiOptions {
  session: string;
  narrow: boolean;
  terminal: boolean;
  /** Rótulo do agente principal (Claude Code, OpenCode). */
  agentLabel: string;
  /** Comando do agente principal e do monitor de um projeto (linhas de shell prontas). */
  mainCmd: (p: ProjectView) => string;
  monitorCmd: (p: ProjectView) => string;
  /** Variáveis da sessão (socket do hub, COLORTERM…). */
  env: () => Record<string, string>;
  cols: number;
  rows: number;
  theme: string;
  level: ColorLevel;
}

interface Tab {
  window: string;
  agentPane: string;
}

export class TmuxUi {
  private tabs = new Map<string, Tab>();
  private agentsWindow = '';
  private created = false;
  private shell = process.env.SHELL || '/bin/sh';

  constructor(private o: TmuxUiOptions) {}

  get session(): string {
    return this.o.session;
  }

  alive(): boolean {
    return tmux('has-session', '-t', this.o.session).status === 0;
  }

  /** Abre as abas do projeto (e a sessão, no primeiro). */
  addProject(p: ProjectView): void {
    if (this.tabs.has(p.id)) return;
    const s = this.o.session;
    const first = !this.created;
    const name = tmuxText(this.o.narrow ? `Trabalho·${p.name}` : p.name);
    const firstCmd = this.o.narrow ? this.o.mainCmd(p) : this.o.monitorCmd(p);
    let window: string;
    if (first) {
      const env = Object.entries(this.o.env()).flatMap(([k, v]) => ['-e', `${k}=${v}`]);
      const r = tmux('new-session', '-d', '-s', s, '-x', String(this.o.cols), '-y', String(this.o.rows), '-n', name, '-c', p.path, ...env, '-P', '-F', '#{window_id}', firstCmd);
      if (r.status !== 0) throw new Error(`Não consegui abrir o tmux: ${r.stderr.trim()}`);
      window = out(r);
      this.created = true;
      this.style();
    } else {
      // No estreito, a janela Agentes fica sempre por último: as novas entram antes dela.
      const where = this.o.narrow && this.agentsWindow ? ['-b', '-t', this.agentsWindow] : ['-t', `${s}:`];
      window = out(tmux('new-window', '-d', ...where, '-n', name, '-c', p.path, '-P', '-F', '#{window_id}', firstCmd));
    }
    tmux('set-option', '-w', '-t', window, '@zproj', p.id);
    const firstPane = out(tmux('display-message', '-p', '-t', window, '#{pane_id}'));
    const label = (pane: string, text: string) => tmux('set-option', '-p', '-t', pane, '@zlabel', text);
    let agentPane: string;
    if (this.o.narrow) {
      agentPane = firstPane;
      if (this.o.terminal) label(out(tmux('split-window', '-v', '-d', '-P', '-F', '#{pane_id}', '-l', '35%', '-t', agentPane, '-c', p.path, this.shell)), 'Terminal');
      if (first) {
        this.agentsWindow = out(tmux('new-window', '-d', '-a', '-t', window, '-n', 'Agentes', '-c', p.path, '-P', '-F', '#{window_id}', this.o.monitorCmd(p)));
        tmux('set-option', '-w', '-t', this.agentsWindow, 'pane-border-status', 'off');
        tmux('set-option', '-w', '-t', this.agentsWindow, '@ztab', 'Agentes');
      }
    } else {
      label(firstPane, 'Agentes');
      agentPane = out(tmux('split-window', '-h', '-b', '-d', '-P', '-F', '#{pane_id}', '-l', '58%', '-t', firstPane, '-c', p.path, this.o.mainCmd(p)));
      if (this.o.terminal) label(out(tmux('split-window', '-v', '-d', '-P', '-F', '#{pane_id}', '-l', '32%', '-t', agentPane, '-c', p.path, this.shell)), 'Terminal');
    }
    label(agentPane, tmuxText(`${this.o.agentLabel} · ${p.name}`));
    this.tabs.set(p.id, { window, agentPane });
    this.windowFormat(window);
    if (this.agentsWindow) this.windowFormat(this.agentsWindow);
    tmux('select-window', '-t', window);
    tmux('select-pane', '-t', agentPane);
  }

  /** Fecha as abas do projeto. */
  removeProject(id: string): void {
    const t = this.tabs.get(id);
    if (!t) return;
    this.tabs.delete(id);
    tmux('kill-window', '-t', t.window);
  }

  kill(): void {
    tmux('kill-session', '-t', this.o.session);
  }

  /** Tema novo (Configurações → Aparência): repinta a sessão e as abas. */
  setTheme(theme: string): void {
    if (theme === this.o.theme || !this.created) return void (this.o.theme = theme);
    this.o.theme = theme;
    this.style();
    for (const t of this.tabs.values()) this.windowFormat(t.window);
    if (this.agentsWindow) this.windowFormat(this.agentsWindow);
  }

  /** Contadores das abas (@ztab, @zrun, @zpend) e o status-right com as aprovações. */
  refresh(projects: ProjectView[], approvals: ApprovalView[]): void {
    if (!this.created) return;
    const taken = new Set<string>(['Agentes']);
    let run = 0;
    let pend = 0;
    for (const p of projects) {
      const t = this.tabs.get(p.id);
      if (!t) continue;
      run += p.running;
      pend += p.approvals;
      tmux('set-option', '-w', '-t', t.window, '@ztab', tmuxText(tabLabel(oneLine(p.name), taken)));
      tmux('set-option', '-w', '-t', t.window, '@zrun', String(p.running));
      tmux('set-option', '-w', '-t', t.window, '@zpend', String(p.approvals));
    }
    if (this.agentsWindow) {
      tmux('set-option', '-w', '-t', this.agentsWindow, '@zrun', String(run));
      tmux('set-option', '-w', '-t', this.agentsWindow, '@zpend', String(pend));
    }
    const c = tmuxColors(getTheme(this.o.theme), this.o.level);
    const n = approvals.length;
    const cat = approvals.some((a) => a.level === 'catastrophic');
    const prefix = (out(tmux('show-options', '-gv', 'prefix')) || 'C-b').replace(/^C-/, 'Ctrl+');
    let long: string;
    let short: string;
    if (!n) {
      long = `#[fg=${c.muted}]${prefix} ←→ troca de painel  q no monitor sai #[default]`;
      short = '';
    } else {
      const mark = cat ? '!!' : '!';
      const color = this.o.level ? `fg=${cat ? c.catastrophic : c.warn},bold` : 'bold';
      long = `#[${color}]${mark} ${n} aprovaç${n > 1 ? 'ões' : 'ão'}: tecla a no monitor #[default]`;
      short = `#[${color}]${mark}${n} #[default]`;
    }
    // Cliente estreito (< 80 colunas): só o contador.
    tmux('set-option', '-t', this.o.session, 'status-right', `#{?#{e|<:#{client_width},80},${short.replace(/,/g, '#,')},${long.replace(/,/g, '#,')}}`);
    tmux('set-option', '-t', this.o.session, 'status-right-length', '60');
  }

  private windowFormat(w: string): void {
    const c = tmuxColors(getTheme(this.o.theme), this.o.level);
    const warn = this.o.level ? `#[fg=${c.warn}]` : '#[bold]';
    const reset = this.o.level ? '#[fg=default]' : '#[nobold]';
    const fmt = ` #{@ztab}#{?#{!=:#{@zrun},0}, ▸#{@zrun},}#{?#{!=:#{@zpend},0}, ${warn}!#{@zpend}${reset},} `;
    tmux('set-option', '-w', '-t', w, 'window-status-format', fmt);
    tmux('set-option', '-w', '-t', w, 'window-status-current-format', fmt);
    // Sempre definidos: "0" quando não há (o formato esconde o zero).
    for (const k of ['@zrun', '@zpend']) if (!out(tmux('show-options', '-wv', '-t', w, k))) tmux('set-option', '-w', '-t', w, k, '0');
  }

  /** Cores e opções da sessão (seção 2.7). */
  private style(): void {
    const s = this.o.session;
    const c = tmuxColors(getTheme(this.o.theme), this.o.level);
    const set = (...a: string[]) => tmux('set-option', '-t', s, ...a);
    const lv = this.o.level;
    set('mouse', 'on');
    // O formato da aba já tem um espaço de cada lado: entre abas ficam 2 (seção 6).
    set('window-status-separator', '');
    set('status-style', lv >= 2 ? `bg=${c.surface},fg=${c.muted}` : 'bg=default,fg=default');
    const word = this.o.narrow ? 'z' : 'zAgent';
    set('status-left', lv ? ` #[fg=${c.accent},bold]${word}#[default] ` : ` #[bold]${word}#[default] `);
    set('window-status-current-style', lv >= 2 ? `fg=${c.fg},bg=${c.selection},bold` : 'reverse,bold');
    set('window-status-bell-style', lv >= 2 ? `fg=${c.bg},bg=${c.warn},bold` : lv ? 'fg=brightyellow,bold,underscore' : 'bold,underscore');
    set('pane-border-style', lv >= 2 ? `fg=${c.border}` : lv ? 'fg=brightblack' : 'default');
    set('pane-active-border-style', lv ? `fg=${c.accent}` : 'bold');
    set('message-style', lv >= 2 ? `bg=${c.surface},fg=${c.fg}` : 'reverse');
    set('mode-style', lv >= 2 ? `bg=${c.selection},fg=${c.fg}` : 'reverse');
    set('pane-border-status', 'top');
    const active = lv ? `#[fg=${c.accent}#,bold]` : '#[bold]';
    const idle = lv ? `#[fg=${c.muted}]` : '';
    set('pane-border-format', `#{?pane_active,${active},${idle}} #{@zlabel} #[default]`);
  }
}
