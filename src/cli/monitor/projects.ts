// Abrir projeto (docs/design-tui.md, seção 5.7): campo "Abrir pasta", projetos abertos e recentes.
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { padEnd, truncate } from '../../core/util/width';
import { blank, line, seg, type Key, type Line, type Seg } from '../tui/screen';
import { clean, para, plural, TextField, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';
import { frame, ttl } from './views';

const tilde = (p: string) => {
  const h = homedir();
  return p === h ? '~' : p.startsWith(h + '/') ? '~' + p.slice(h.length) : p;
};
const expand = (p: string) => resolve(p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);

export class ProjectsView implements View {
  name = 'projetos';
  tf = new TextField();
  /** -1 = campo; 0.. = item da lista (abertos e depois recentes). */
  sel = -1;
  state: 'idle' | 'opening' | 'nogit' = 'idle';
  err = '';
  focus = 2;

  modal() {
    return this.sel === -1;
  }

  private lists(app: App) {
    const open = app.projects;
    const paths = new Set(open.map((p) => p.path));
    const recent = (app.settings?.projects.recent ?? []).filter((p) => !paths.has(p));
    return { open, recent };
  }

  render(app: App, W: number, H: number): Line[] {
    const { open, recent } = this.lists(app);
    const body: Line[] = [line([seg(' '), seg('Abrir pasta', 'fg', { bold: true })])];
    const f = this.tf.render(W - 1, this.sel === -1 ? 'selection' : undefined);
    body.push(line([this.sel === -1 ? seg('❯', 'accent') : seg(' '), ...f.segs], this.sel === -1 ? 'selection' : undefined));
    if (this.state === 'opening') body.push(line([seg(` Abrindo ${clean(this.tf.value)}…`, 'muted')]));
    else if (this.err) body.push(...para(this.err, W, 'error'));
    else if (this.state === 'nogit') body.push(...para(`! ${clean(this.tf.value)} não é um repositório git. Os agentes vão trabalhar direto na pasta, sem isolamento.`, W, 'warn'));
    body.push(blank());
    const item = (i: number, name: string, path: string, extra: Seg[]): Line => {
      const on = i === this.sel;
      if (on) this.focus = body.length + 1;
      const nw = 17;
      const pw = W >= 80 ? 36 : 20;
      return line([on ? seg('❯  ', 'accent') : seg('   '), seg(' '), seg((clean(name) + ' '.repeat(nw)).slice(0, nw), 'fg', { bold: on }), seg(padEnd(truncate(tilde(clean(path)), pw - 1), pw), 'muted'), ...extra], on ? 'selection' : undefined);
    };
    if (!open.length && !recent.length) body.push(...para('Nenhum projeto recente. Digite o caminho de uma pasta e tecle enter.', W));
    if (open.length) {
      body.push(line([seg(' '), seg('Abertos', 'fg', { bold: true })]));
      open.forEach((p, i) => {
        const extra: Seg[] = [];
        if (p.running) extra.push(seg(W >= 80 ? `▸ ${p.running} rodando  ` : `▸${p.running} `, 'running'));
        if (p.approvals) extra.push(seg(W >= 80 ? `! ${plural(p.approvals, 'aprovação', 'aprovações')}  ` : `!${p.approvals} `, 'warn'));
        if (p.id === app.pid) extra.push(seg(' este', 'muted'));
        body.push(item(i, p.name, p.path, extra));
      });
    }
    if (recent.length) {
      body.push(line([seg(' '), seg('Recentes', 'fg', { bold: true })]));
      recent.forEach((p, i) => body.push(item(open.length + i, basename(p), p, [])));
    }
    const keys: KeyPair[] =
      this.state === 'nogit' ? [['enter', 'abrir assim'], ['esc', 'voltar']]
      : W >= 80 ? [['enter', 'abrir'], ['↑↓', 'escolher'], ['digite', 'para escrever um caminho'], ['esc', 'voltar']]
      : [['enter', 'abrir'], ...(open.length + recent.length ? [['↓', 'lista'] as KeyPair] : []), ['esc', 'voltar']];
    return frame(app, W, H, ttl('Projetos'), body, keys, { help: this.state !== 'nogit' });
  }

  async key(app: App, k: Key): Promise<void> {
    const { open, recent } = this.lists(app);
    const n = open.length + recent.length;
    if (k === 'esc' || (k === 'q' && this.sel >= 0)) return app.pop();
    if (k === 'down') return void (this.sel = Math.min(n - 1, this.sel + 1));
    if (k === 'up') return void (this.sel = Math.max(-1, this.sel - 1));
    if (this.sel === -1 && k !== 'enter') {
      this.tf.key(k);
      this.err = '';
      this.state = 'idle';
      return;
    }
    if (k !== 'enter') return;
    if (this.sel >= 0 && this.sel < open.length) return this.show(app, open[this.sel].id, true);
    const path = this.sel >= 0 ? recent[this.sel - open.length] : expand(this.tf.value.trim());
    if (!path) return;
    if (this.sel === -1) {
      if (!existsSync(path) || !statSync(path).isDirectory()) return void (this.err = `✗ Pasta não encontrada: ${clean(this.tf.value.trim())}`);
      if (!existsSync(join(path, '.git')) && this.state !== 'nogit') return void (this.state = 'nogit');
    }
    const was = open.find((p) => p.path === path);
    if (was) return this.show(app, was.id, true);
    this.state = 'opening';
    app.changed();
    try {
      const p = await app.api.openProject(path);
      if (!app.projects.some((x) => x.id === p.id)) app.projects = [...app.projects, p];
      await this.show(app, p.id, false);
      app.flash(`✓ ${clean(p.name)} aberto.`);
    } catch (e) {
      this.state = 'idle';
      this.err = `✗ ${clean(App.why(e))}`;
    }
  }

  /** Mostra o projeto: no layout estreito vira o projeto em foco; no largo, a janela dele. */
  private async show(app: App, id: string, already: boolean) {
    const p = app.projects.find((x) => x.id === id);
    app.pop();
    if (app.wide && app.opts.onSwitchProject) await app.opts.onSwitchProject(id);
    else if (id !== app.pid) {
      app.pid = id;
      await app.loadProject();
    }
    if (already && p) app.flash(`${clean(p.name)} já estava aberto. Mostrando ${clean(p.name)}.`);
  }
}
