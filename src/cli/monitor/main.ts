// Tela principal do monitor: cabeçalho, lista de cards (sanfona), detalhe, campos m/n/r,
// confirmações de sair e integrar, e as teclas da seção 9.3.
import { relative } from 'node:path';
import type { AgentSnapshot } from '../../core/types';
import { isActive } from '../../core/types';
import { blank, line, seg, type Key, type Line } from '../tui/screen';
import { clean, Confirm, fill, keyBar, kv, para, plural, TextField, windowed, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';
import { actionLines, agentLabel, cardFoot, cardFull, cardHead, header } from './cards';
import { BoardView, CleanView, DiffView, MergeView, ProjectsView, RemoveView } from './views';
import { SettingsView } from '../settings/screen';

type FieldKind = 'msg' | 'name' | 'task' | 'resume';
interface Field {
  kind: FieldKind;
  tf: TextField;
  prompt: string;
  error?: string;
  agentId?: string;
  name?: string;
  needText?: boolean;
}

const STOPPABLE = new Set(['running', 'preparing', 'queued', 'waiting']);
export const POLICY: Record<string, string> = { review: 'Revisão por agente', ask: 'Perguntar', auto: 'Sim automático' };

/** Teclas de cada estado na barra (seção 4.7). */
const STATE_KEYS: Record<string, KeyPair[]> = {
  running: [['s', 'parar'], ['d', 'diff']],
  preparing: [['s', 'cancelar']],
  queued: [['s', 'cancelar']],
  waiting: [['s', 'cancelar']],
  interrupted: [['r', 'retomar'], ['x', 'arquivar'], ['D', 'apagar'], ['d', 'diff']],
  skipped: [['x', 'arquivar'], ['D', 'apagar']],
  stopped: [['m', 'mensagem'], ['d', 'diff'], ['M', 'juntar'], ['x', 'arquivar'], ['D', 'apagar']],
  failed: [['m', 'mensagem'], ['d', 'diff'], ['x', 'arquivar'], ['D', 'apagar']],
  done: [['d', 'diff'], ['M', 'juntar'], ['D', 'apagar'], ['m', 'mensagem'], ['x', 'arquivar']],
};

export class MainView implements View {
  name = 'monitor';
  detail = false;
  scroll = 0;
  field?: Field;
  confirm?: { kind: 'quit' | 'integrate'; c: Confirm; base?: string; names?: string[] };
  focus = 1;

  modal() {
    return !!this.field || !!this.confirm;
  }

  private selected(app: App): AgentSnapshot | undefined {
    return app.agents.find((a) => a.id === app.sel);
  }

  render(app: App, W: number, H: number): Line[] {
    const head = header(app, W);
    if (app.conn === 'loading') return [head, line([seg(' Conectando ao hub…', 'muted')]), ...fill([], H - 3), keyBar([['q', 'sair']], W)];
    if (app.conn === 'down' && !app.agents.length) {
      const body = [
        line([seg(' '), seg('✗ O hub do zAgent parou.', 'error')]),
        ...para('Os agentes pararam junto. O histórico está salvo em .zagent/state/. Feche e abra o zAgent de novo: os agentes aparecem como interrompidos (r retoma).', W),
      ];
      return [head, ...fill(body, H - 2), keyBar([['q', 'sair']], W)];
    }
    const bottom = this.bottom(app, W);
    const h = H - 1 - bottom.length;
    const body = this.detail && this.selected(app) ? this.detailLines(app, W, h) : this.listLines(app, W, h);
    return [head, ...fill(body, h), ...bottom];
  }

  /** Campo, confirmação ou barra de teclas. */
  private bottom(app: App, W: number): Line[] {
    if (this.confirm?.kind === 'quit') {
      const n = app.projects.reduce((s, p) => s + p.active, 0) || app.agents.filter((a) => isActive(a.status)).length;
      const np = app.projects.filter((p) => p.active > 0).length || (n ? 1 : 0);
      const na = app.approvals.length;
      const parts: string[] = [];
      if (n) parts.push(`${plural(n, 'agente trabalha', 'agentes trabalham')} em ${plural(np, 'projeto', 'projetos')}`);
      if (na) parts.push(`${plural(na, 'aprovação espera', 'aprovações esperam')} você`);
      const what = parts.length ? parts.join(' e ') + '. ' : '';
      const c = this.confirm.c;
      return [
        line([seg('─'.repeat(W), 'border')]),
        line([seg(' '), seg('Sair do zAgent?', 'fg', { bold: true })]),
        ...para(`${what}Ao sair, os agentes param e as aprovações são recusadas. Na próxima vez, eles aparecem como interrompidos (r retoma).`, W),
        ...para(W >= 72 ? 'Para sair sem parar nada, deixe o zAgent em segundo plano: Ctrl+b d.' : 'Para sair sem parar nada: Ctrl+b d.', W),
        ...(c.hint ? para(c.hint, W, 'warn') : [blank()]),
        keyBar([['s', 'sair'], ['n', 'ficar']], W, { help: false }),
      ];
    }
    if (this.confirm?.kind === 'integrate') {
      const names = this.confirm.names ?? [];
      return [
        ...para(`Integrar ${plural(names.length, 'agente pronto', 'agentes prontos')} (${names.join(', ')}) numa branch nova e abrir um revisor para rodar build e testes?`, W),
        ...para(`${this.confirm.base ?? 'A branch do projeto'} não muda. O revisor gasta tokens.`, W),
        blank(),
        keyBar([['enter', 'integrar'], ['esc', 'cancelar']], W, { help: false }),
      ];
    }
    if (this.field) {
      const f = this.field;
      const keys: KeyPair[] =
        f.kind === 'name' ? [['enter', 'seguir'], ['esc', 'cancelar']]
        : f.kind === 'task' ? [['enter', 'criar'], ['esc', 'cancelar']]
        : f.kind === 'resume' ? [['enter', 'retomar'], ['esc', 'cancelar'], ['ctrl+u', 'limpar']]
        : [['enter', 'enviar'], ['esc', 'cancelar'], ['ctrl+u', 'limpar'], ['←→', 'mover'], ['home end', 'início e fim']];
      return [
        ...para(f.prompt, W),
        f.tf.render(W),
        ...(f.error ? [line([seg(' '), seg(f.error, 'error')])] : []),
        keyBar(keys, W),
      ];
    }
    return [keyBar(this.keys(app), W, { flash: app.flashNow })];
  }

  private keys(app: App): KeyPair[] {
    const a = this.selected(app);
    const out: KeyPair[] = [];
    if (app.approvals.length) out.push(['a', `aprovar (${app.approvals.length})`]);
    if (this.detail && a) out.push(['↑↓', 'rolar'], ...(STATE_KEYS[a.status] ?? []), ['b', 'quadro'], ['esc', 'voltar']);
    else {
      if (a) out.push(...(STATE_KEYS[a.status] ?? []), ['enter', 'abrir']);
      // Prioridade da seção 4.7: as gerais antes de integrar e limpeza.
      out.push(['n', 'novo'], ['b', 'quadro'], ['o', 'projetos'], [',', 'config'], ['q', 'sair']);
      if (app.agents.some((x) => x.status === 'done')) out.push(['i', 'integrar'], ['C', 'limpeza']);
    }
    const seen = new Set<string>();
    return out.filter(([k]) => !seen.has(k) && !!seen.add(k));
  }

  private listLines(app: App, W: number, h: number): Line[] {
    const name = app.project?.name ?? '';
    if (!app.agents.length) {
      const how = app.wide ? 'Peça ao agente principal, no painel ao lado, ou tecle n para criar um.' : `Peça ao agente principal, na aba ${name}, ou tecle n para criar um agente.`;
      return [blank(), ...para('Nenhum agente neste projeto ainda.', W), ...para(how, W)];
    }
    const out: Line[] = [];
    const nInt = app.agents.filter((a) => a.status === 'interrupted').length;
    if (nInt) {
      const who = nInt === 1 ? '1 agente parou' : `${nInt} agentes pararam`;
      const t = W < 50 ? `↯ ${plural(nInt, 'interrompido', 'interrompidos')}. r retoma.`
        : W >= 80 ? `↯ ${who} quando o zAgent fechou. Selecione e tecle r para retomar.`
        : `↯ ${who} quando o zAgent fechou. r retoma.`;
      out.push(line([seg(' '), seg(t, 'interrupted')]));
    }
    if (app.conn === 'reconnecting') out.push(line([seg(' (mostrando o último estado recebido)', 'muted')]));
    const room = h - out.length;
    const si = Math.max(0, app.agents.findIndex((a) => a.id === app.sel));
    const full = cardFull(app, app.agents[si], W, true);
    const twoLine = full.length + 2 * Math.min(3, app.agents.length - 1) <= room;
    const blocks = app.agents.map((a, i) => (i === si ? full : twoLine ? [cardHead(app, a, W, false), cardFoot(app, a, W)] : [cardHead(app, a, W, false)]));
    // Janela que mostra o escolhido, com "↑ mais N acima" e "↓ mais N abaixo".
    let start = 0;
    const span = (s: number, e: number) => blocks.slice(s, e + 1).reduce((n, b) => n + b.length, 0);
    while (start < si && span(start, si) + (start ? 1 : 0) + (si < blocks.length - 1 ? 1 : 0) > room) start++;
    const list: Line[] = [];
    if (start) list.push(line([seg(' '), seg(`↑ mais ${start} acima`, 'muted')]));
    let i = start;
    for (; i < blocks.length; i++) {
      const need = blocks[i].length + (i < blocks.length - 1 ? 1 : 0);
      if (list.length + need > room && i > si) break;
      list.push(...blocks[i]);
    }
    if (i < blocks.length) list.push(line([seg(' '), seg(`↓ mais ${blocks.length - i} abaixo`, 'muted')]));
    this.focus = 1 + out.length + (start ? 1 : 0) + span(start, si - 1);
    return [...out, ...list.slice(0, room)];
  }

  private detailLines(app: App, W: number, h: number): Line[] {
    const a = this.selected(app)!;
    const pol = POLICY[app.settings?.guard.policy ?? 'review'];
    const path = app.project?.path;
    const top: Line[] = [
      cardHead(app, a, W, true),
      ...kv('agente', `${agentLabel(a.backend)}${a.model ? `, modelo ${clean(a.model)}` : ''}`, W, 8),
      ...kv('guarda', pol, W, 8),
      ...(a.branch ? kv('branch', clean(a.branch) + (a.baseRef ? `, saiu de ${clean(a.baseRef)}` : ''), W, 8, 2, 'accent2') : []),
      ...kv('pasta', path ? relative(path, a.cwd) || '.' : a.cwd, W, 8, 2, 'accent2'),
      ...kv('tarefa', clean(a.task), W, 8),
      line([seg('  ' + '─'.repeat(Math.max(0, W - 4)), 'border')]),
    ];
    const acts = actionLines(app, a, W, Infinity);
    const room = Math.max(1, h - top.length - 1);
    const win = windowed(acts, this.scroll, room);
    this.scroll = win.top;
    this.focus = 1;
    return [...top, ...win.lines, cardFoot(app, a, W)];
  }

  async key(app: App, k: Key): Promise<void> {
    if (this.confirm) return this.confirmKey(app, k);
    if (this.field) return this.fieldKey(app, k);
    const a = this.selected(app);
    const idx = app.agents.findIndex((x) => x.id === app.sel);
    const move = (d: number) => {
      const n = app.agents.length;
      if (!n) return;
      app.sel = app.agents[Math.max(0, Math.min(n - 1, idx + d))].id;
    };
    if (this.detail && ['up', 'k', 'down', 'j', 'pageup', 'pagedown', 'g', 'G'].includes(k)) {
      const d = { up: -1, k: -1, down: 1, j: 1, pageup: -10, pagedown: 10, g: -1e9, G: 1e9 }[k as 'up'] ?? 0;
      this.scroll = Math.max(0, this.scroll + d);
      return;
    }
    switch (k) {
      case 'up': case 'k': case 'shift-tab': return move(-1);
      case 'down': case 'j': case 'tab': return move(1);
      case 'pageup': return move(-5);
      case 'pagedown': return move(5);
      case 'g': return move(-1e9);
      case 'G': return move(1e9);
      case 'enter': this.detail = !this.detail && !!a; this.scroll = 0; return;
      case 'esc': this.detail = false; return;
      case 'n': return this.openNew(app);
      case 'b': return app.push(new BoardView());
      case 'o': return app.push(new ProjectsView());
      case ',': return app.push(new SettingsView());
      case 'C': return app.push(new CleanView());
      case '[': case ']': return this.switchProject(app, k === ']' ? 1 : -1);
      case 'c': return app.flash('A tecla c virou M: juntar com prévia.');
      case 'i': return this.openIntegrate(app);
      case 'q': {
        const busy = app.projects.some((p) => p.active > 0) || app.agents.some((x) => isActive(x.status)) || app.approvals.length > 0;
        if (!busy) return app.done?.('quit');
        this.confirm = { kind: 'quit', c: new Confirm(2, '', app.now()) };
        return;
      }
      case 'ctrl-c': this.confirm = { kind: 'quit', c: new Confirm(2, '', app.now()) }; return;
    }
    if (!a) return;
    const nm = clean(a.name);
    switch (k) {
      case 's':
        if (STOPPABLE.has(a.status)) await this.call(app, () => app.api.stop(app.pid, a.id));
        return;
      case 'm':
        if (!['done', 'failed', 'stopped'].includes(a.status)) return app.flash('m vale para agentes prontos, com erro ou parados.');
        return this.openMsg(app, a, '');
      case 'r':
        if (a.status !== 'interrupted') return app.flash(app.wide ? `r retoma só agentes interrompidos. Para continuar ${nm}, use m (mensagem).` : 'r retoma só agentes interrompidos. Use m.');
        this.field = a.sessionId
          ? { kind: 'resume', tf: new TextField(), agentId: a.id, prompt: app.wide ? `Retomar ${nm} pela sessão salva. Instrução (enter vazio = "Continue a tarefa de onde parou."):` : `Retomar ${nm}. Instrução (enter vazio = continuar):` }
          : { kind: 'resume', tf: new TextField(), agentId: a.id, needText: true, prompt: `${nm} não tem sessão salva. Diga o que ele deve fazer (começa do zero no mesmo worktree):` };
        return;
      case 'x':
        if (STOPPABLE.has(a.status)) return app.flash(`Pare ${nm} com s antes de arquivar.`);
        return this.call(app, () => app.api.archive(app.pid, a.id));
      case 'd': return app.push(new DiffView(a));
      case 'M':
        if (STOPPABLE.has(a.status)) return app.flash(`Espere ${nm} terminar ou pare com s.`);
        if (a.status !== 'done' && a.status !== 'stopped') return app.flash('M vale para agentes prontos ou parados.');
        return app.push(new MergeView(a));
      case 'D':
        if (a.status === 'running' || a.status === 'preparing' || a.status === 'queued') return app.flash(`Pare ${nm} com s antes de apagar.`);
        return app.push(new RemoveView(a));
    }
  }

  /** Abre o campo de mensagem (também usado pelo conflito do juntar, com o texto pronto). */
  openMsg(app: App, a: AgentSnapshot, text: string) {
    const nm = clean(a.name);
    this.field = { kind: 'msg', tf: new TextField(text), agentId: a.id, prompt: app.wide ? `Mensagem para ${nm} (continua a sessão de onde parou):` : `Mensagem para ${nm} (continua a sessão):` };
  }

  private openNew(app: App) {
    const s = app.settings;
    const main = s?.agents.defaultMain ?? 'claude';
    const id = app.workerAgent ?? (!s || s.agents.defaultWorker === 'same' ? main : s.agents.defaultWorker);
    const model = s?.agents.models[id]?.worker || 'padrão da CLI';
    this.field = { kind: 'name', tf: new TextField(), prompt: `Novo agente (${agentLabel(id)}, ${model}). Nome:` };
  }

  private async openIntegrate(app: App) {
    const ready = app.agents.filter((a) => a.status === 'done');
    if (!ready.length) return app.flash('Nenhum agente pronto para integrar.');
    this.confirm = { kind: 'integrate', c: new Confirm(1, '', app.now()), names: ready.map((a) => clean(a.name)) };
    try {
      this.confirm.base = (await app.api.mergePreview(app.pid, ready[0].id)).target;
    } catch {
      /* sem a base, o texto diz "A branch do projeto" */
    }
  }

  private async switchProject(app: App, d: number) {
    const n = app.projects.length;
    if (n < 2) return app.flash('Só há um projeto aberto. Abra outro com o.');
    const i = (app.projects.findIndex((p) => p.id === app.pid) + d + n) % n;
    const p = app.projects[i];
    if (app.wide && app.opts.onSwitchProject) return void (await app.opts.onSwitchProject(p.id));
    app.pid = p.id;
    this.detail = false;
    await app.loadProject();
    app.flash(`Mostrando ${clean(p.name)} (${i + 1}/${n}).`);
  }

  private async confirmKey(app: App, k: Key) {
    const cf = this.confirm!;
    const r = cf.c.key(k, app.now());
    if (r === 'no') this.confirm = undefined;
    if (r !== 'yes') return;
    this.confirm = undefined;
    if (cf.kind === 'quit') return app.done?.('quit');
    await this.call(app, () => app.api.integrate(app.pid, { verify: true }));
  }

  private async fieldKey(app: App, k: Key) {
    const f = this.field!;
    const r = f.tf.key(k);
    if (r === 'esc') return void (this.field = undefined);
    if (r !== 'enter') return void (f.error = undefined);
    const text = f.tf.value.trim();
    const a = app.agents.find((x) => x.id === f.agentId);
    if (f.kind === 'name') {
      const err = !/^[a-z0-9-]{1,24}$/.test(text) ? '✗ Use letras minúsculas, números e -, até 24.'
        : text === 'todos' || text === 'principal' ? '✗ Nome reservado: escolha outro.'
        : app.agents.some((x) => x.name === text) ? '✗ Já existe um agente com esse nome.' : '';
      if (err) return void (f.error = err);
      this.field = { kind: 'task', tf: new TextField(), name: text, prompt: `Tarefa de ${text}:` };
      return;
    }
    if (f.kind === 'task') {
      if (!text) return;
      this.field = undefined;
      return this.call(app, () => app.api.spawn(app.pid, { name: f.name!, task: text }));
    }
    if (!a) return void (this.field = undefined);
    const nm = clean(a.name);
    if (f.kind === 'msg') {
      if (!text) return;
      this.field = undefined;
      return this.call(app, () => app.api.continueAgent(app.pid, a.id, text));
    }
    if (f.needText && !text) return void (f.error = 'Escreva a instrução.');
    this.field = undefined;
    try {
      await app.api.resume(app.pid, a.id, text || 'Continue a tarefa de onde parou.');
      app.flash(`✓ ${nm} retomado.`);
    } catch (e) {
      app.flash(`✗ Não consegui retomar ${nm}: ${clean(App.why(e))}.`, 6000);
    }
  }

  /** Chama o hub e mostra o erro como flash. */
  private async call(app: App, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      app.flash(`✗ ${clean(App.why(e))}`, 6000);
    }
  }
}
