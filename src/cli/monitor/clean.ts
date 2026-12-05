// Limpeza (docs/design-tui.md, seção 5.6): worktrees e branches zagent/*, em simulação até confirmar.
import type { CleanItem, CleanPlan } from '../../core/hub/api';
import { blank, line, seg, type Key, type Line, type Seg } from '../tui/screen';
import { clean, Confirm, para, plural, type KeyPair } from '../tui/widgets';
import { App, type View } from './app';
import { frame, ttl } from './views';

type Mark = 'x' | ' ' | '-';
const why = (e: unknown) => clean(App.why(e));
const shortDir = (p: string) => clean(p).replace(/^.*?(\.zagent\/)/, '$1');

export class CleanView implements View {
  name = 'limpeza';
  state: 'loading' | 'list' | 'confirm' | 'result' | 'error' = 'loading';
  plan?: CleanPlan;
  marks: Mark[] = [];
  sel = 0;
  c?: Confirm;
  removed: string[] = [];
  kept: Array<[string, string]> = [];
  msg = '';
  focus = 1;
  private started = false;

  modal() {
    return this.state === 'confirm';
  }

  private async load(app: App) {
    try {
      this.plan = await app.api.cleanPlan(app.pid);
      this.marks = this.plan.items.map((i) => (i.active ? '-' : i.merged && !i.dirty ? 'x' : ' '));
      this.state = 'list';
    } catch (e) {
      this.state = 'error';
      this.msg = why(e);
    }
    app.changed();
  }

  private agentName(app: App, i: CleanItem) {
    return i.agentId ? clean(app.agents.find((a) => a.id === i.agentId)?.name ?? i.branch.replace(/^zagent\//, '')) : '-';
  }
  private situation(i: CleanItem, wide: boolean): [string, string] {
    if (i.active) return ['rodando', wide ? 'em uso: não mexo' : 'em uso'];
    if (i.dirty) return ['mudanças', wide ? `${plural(i.uncommittedFiles, 'arquivo não salvo', 'arquivos não salvos')}` : `${i.uncommittedFiles} arq.`];
    if (!i.merged) return i.agentId ? ['não juntada', wide ? `${plural(i.commits, 'commit', 'commits')} só nessa branch` : plural(i.commits, 'commit', 'commits')] : ['sem agente', ''];
    return ['juntada', ''];
  }
  private marked() {
    return this.plan!.items.filter((_, i) => this.marks[i] === 'x');
  }

  render(app: App, W: number, H: number): Line[] {
    if (!this.started) {
      this.started = true;
      void this.load(app);
    }
    const t = ttl('Limpeza', clean(app.project?.name));
    const back: KeyPair[] = [['esc', 'voltar']];
    if (this.state === 'loading') return frame(app, W, H, t, [line([seg(' Procurando worktrees e branches zagent/*…', 'muted')])], back);
    if (this.state === 'error') return frame(app, W, H, t, para(`✗ Não consegui listar: ${this.msg}.`, W, 'error'), back);
    if (this.state === 'result')
      return frame(app, W, H, t, [
        line([seg(' '), seg(`✓ ${plural(this.removed.length, 'item apagado', 'itens apagados')}.`, 'ok')]),
        ...this.kept.flatMap(([b, r]) => para(`✗ ${clean(b)}: ${r}`, W, 'error')),
      ], back, { right: [seg('feito', 'ok')] });
    const items = this.plan!.items;
    if (!items.length) return frame(app, W, H, t, para('Nada para limpar: não há worktrees nem branches zagent/* neste projeto.', W), back);
    const sel = this.marked();
    if (this.state === 'confirm') {
      const c = this.c!;
      if (c.level === 2) {
        const wt = sel.filter((i) => i.worktree).length;
        return frame(app, W, H, t, [
          line([seg(' '), seg(`Apagar ${plural(sel.length, 'item juntado', 'itens juntados')}?`, 'fg', { bold: true })]),
          ...para(`${plural(wt, 'worktree', 'worktrees')} e ${plural(sel.length, 'branch', 'branches')}. Tudo já está em ${clean(this.plan!.target)}.`, W, 'fg', 3),
          blank(),
          ...(c.hint ? para(c.hint, W, 'warn') : []),
        ], [['s', 'apagar'], ['n', 'voltar']], { help: false, right: [] });
      }
      const risky = sel.filter((i) => !i.merged || i.dirty);
      return frame(app, W, H, t, [
        ...para('! Entre os marcados há trabalho não juntado:', W, 'danger'),
        ...risky.flatMap((i) => para(`${this.agentName(app, i)}: ${i.dirty ? `${plural(i.uncommittedFiles, 'arquivo não salvo', 'arquivos não salvos')} no worktree` : `${plural(i.commits, 'commit', 'commits')} só na branch ${clean(i.branch)}`}`, W, 'fg', 3)),
        ...para('Isso se perde e não dá para desfazer.', W),
        blank(),
        ...para('Para confirmar, digite apagar:', W),
        c.field!.render(W),
        ...(c.hint ? [line([seg(' '), seg(c.hint, 'warn')])] : []),
      ], [['enter', 'apagar'], ['esc', 'voltar']], { help: false, right: [] });
    }
    const onlyMerged = sel.every((i) => i.merged && !i.dirty);
    const wide = W >= 80;
    const marked = `${sel.length}${sel.length && onlyMerged ? ', só os juntados' : ''}`;
    const body: Line[] = [
      ...para(wide ? `Marcados: ${plural(sel.length, 'item', 'itens')}${sel.length && onlyMerged ? ', só os juntados' : ''}. Espaço marca e desmarca.` : `Nada foi apagado ainda. Marcados: ${marked}.`, W),
      blank(),
    ];
    const pad = (t: string, n: number) => (t + ' '.repeat(n)).slice(0, n);
    items.forEach((i, n) => {
      const on = n === this.sel;
      const [sit, extra] = this.situation(i, wide);
      const segs: Seg[] = [
        on ? seg('❯ ', 'accent') : seg('  '),
        seg(`[${this.marks[n]}] `),
        seg(pad(this.agentName(app, i), 10), 'fg', { bold: true }),
        seg(pad(sit, 14), i.active ? 'running' : i.merged && !i.dirty ? 'ok' : 'warn'),
      ];
      if (wide) {
        // Colunas fixas (seção 5.6): o que existe, a pasta (ou a branch) e o detalhe.
        const what = i.worktree ? 'worktree + branch' : 'branch';
        const where = i.worktree ? shortDir(i.worktree) : clean(i.branch);
        segs.push(seg(pad(what, 20)), seg(pad(where, 28), 'accent2'), seg(extra || (i.worktree ? clean(i.branch) : ''), 'muted'));
      } else {
        segs.push(seg(i.worktree ? 'worktree + branch' : `branch ${clean(i.branch)}`));
        if (extra) segs.push(seg('  ' + extra, 'muted'));
      }
      body.push(line(segs, on ? 'selection' : undefined));
      if (on) this.focus = body.length;
    });
    body.push(blank(), ...para(wide ? 'Nunca mexe em agente rodando. Só apaga dentro de .zagent/. Pela linha de comando: zagent clean.' : 'Nunca mexe em agente rodando. Só apaga em .zagent/.', W, 'muted'));
    const keys: KeyPair[] = wide ? [['↑↓', 'escolher'], ['espaço', 'marcar'], ['D', 'apagar marcados'], ['esc', 'voltar']] : [['espaço', 'marcar'], ['D', 'apagar'], ['esc', 'voltar']];
    if (wide) return frame(app, W, H, [...t, seg('  simulação: nada foi apagado ainda', 'muted')], body, keys);
    return frame(app, W, H, t, body, keys, { right: [seg('simulação', 'muted')] });
  }

  async key(app: App, k: Key): Promise<void> {
    if (this.state === 'confirm') {
      const r = this.c!.key(k, app.now());
      if (r === 'no') this.state = 'list';
      if (r === 'yes') await this.run(app);
      return;
    }
    if (k === 'esc' || k === 'q') return app.pop();
    if (this.state !== 'list') return;
    const n = this.plan!.items.length;
    if (k === 'up' || k === 'k') this.sel = Math.max(0, this.sel - 1);
    else if (k === 'down' || k === 'j') this.sel = Math.min(n - 1, this.sel + 1);
    else if (k === 'space' || k === ' ') {
      if (this.marks[this.sel] !== '-') this.marks[this.sel] = this.marks[this.sel] === 'x' ? ' ' : 'x';
    } else if (k === 'D') {
      const sel = this.marked();
      if (!sel.length) return app.flash('Marque ao menos um item com espaço.');
      this.c = sel.some((i) => !i.merged || i.dirty) ? new Confirm(3, 'apagar', app.now()) : new Confirm(2, '', app.now());
      this.state = 'confirm';
    }
  }

  /** Apaga só os marcados (por branch); o hub nunca mexe em agente ativo. */
  private async run(app: App) {
    const sel = this.marked();
    const force = sel.some((i) => !i.merged || i.dirty);
    try {
      const r = await app.api.clean(app.pid, { force, ids: sel.map((i) => i.branch) });
      this.removed = r.removed;
      this.kept = r.kept.map((x): [string, string] => [x.branch, clean(x.reason)]);
    } catch (e) {
      this.kept = sel.map((i): [string, string] => [i.branch, why(e)]);
    }
    this.state = 'result';
    const gone = new Set(this.removed);
    app.agents = app.agents.filter((a) => !gone.has(a.branch ?? ''));
  }
}
