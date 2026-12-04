// Cabeçalho e cards do monitor (docs/design-tui.md, seções 4.2 e 4.3).
import type { AgentSnapshot, FeedItem } from '../../core/types';
import { truncate } from '../../core/util/width';
import { fit, line, seg, segsWidth, spread, type Line, type Seg } from '../tui/screen';
import { clean, fmtCost, fmtTime, fmtTok, plural, STATUS } from '../tui/widgets';
import type { AgentStatus } from '../../core/types';
import type { App } from './app';

export const STATE_ORDER: AgentStatus[] = ['running', 'preparing', 'queued', 'waiting', 'interrupted', 'failed', 'done'];
export const LONG: Partial<Record<AgentStatus, [string, string]>> = {
  running: ['rodando', 'rodando'],
  preparing: ['preparando', 'preparando'],
  queued: ['na fila', 'na fila'],
  waiting: ['esperando', 'esperando'],
  interrupted: ['interrompido', 'interrompidos'],
  failed: ['erro', 'erros'],
  done: ['pronto', 'prontos'],
};


export const agentLabel = (b: string) => (b === 'opencode' ? 'OpenCode' : 'Claude Code');

/** Cabeçalho (fundo `surface`), tirando coisas na ordem da seção 4.2 quando falta espaço. */
export function header(app: App, W: number): Line {
  const p = app.project;
  const inner = W - 2;
  const counts = new Map<string, number>();
  for (const a of app.agents) counts.set(a.status, (counts.get(a.status) ?? 0) + 1);
  const cost = app.agents.reduce((n, a) => n + a.costUsd, 0);
  const pos = app.projects.length > 1 ? ` ${app.projects.findIndex((x) => x.id === app.pid) + 1}/${app.projects.length}` : '';
  const conn = app.connBadge();
  const build = (o: { long: boolean; cost: boolean; badgeLong: boolean; nameW: number; drop: number }): [Seg[], Seg[]] => {
    const name = truncate(p?.name ?? '', o.nameW);
    const left: Seg[] = [seg('z', 'accent', { bold: true }), seg('  '), seg(name, 'fg', { bold: true }), seg(pos, 'muted')];
    // Ordem em que contadores saem: pronto, na fila, esperando, preparando.
    const dropped = ['done', 'queued', 'waiting', 'preparing'].slice(0, o.drop);
    const parts: Seg[][] = [];
    for (const s of STATE_ORDER) {
      const n = counts.get(s) ?? 0;
      if (!n || dropped.includes(s)) continue;
      const st = STATUS[s];
      parts.push(o.long ? [seg(st.sym, st.role), seg(` ${n} ${LONG[s]![n === 1 ? 0 : 1]}`)] : [seg(st.sym, st.role), seg(String(n))]);
    }
    parts.forEach((p, i) => left.push(seg(i ? (o.long ? '  ' : ' ') : '  '), ...p));
    if (o.cost && cost > 0) left.push(seg('  '), seg(fmtCost(cost), 'muted'));
    return [left, conn ?? app.approvalBadge(o.badgeLong)];
  };
  const tries = [
    { long: W >= 72, cost: true, badgeLong: true, nameW: 40, drop: 0 },
    { long: false, cost: true, badgeLong: true, nameW: 40, drop: 0 },
    { long: false, cost: false, badgeLong: true, nameW: 40, drop: 0 },
    { long: false, cost: false, badgeLong: false, nameW: 40, drop: 0 },
    { long: false, cost: false, badgeLong: false, nameW: 6, drop: 0 },
    ...[1, 2, 3, 4].map((drop) => ({ long: false, cost: false, badgeLong: false, nameW: 6, drop })),
  ];
  let pick = build(tries[tries.length - 1]);
  for (const t of tries) {
    const [l, r] = build(t);
    if (segsWidth(l) + segsWidth(r) + (r.length ? 1 : 0) <= inner) {
      pick = [l, r];
      break;
    }
  }
  const body = spread(pick[0], pick[1], inner);
  return line([seg(' '), ...body.segs, seg(' ')], 'surface');
}

/** Etiqueta e texto de uma ação do feed, ou nada se o item não vira linha de ação. */
function action(f: FeedItem): [string, string, 'fg' | 'error' | 'warn'] | undefined {
  if (f.kind === 'tool') return [f.tool ?? 'tool', clean(f.text), 'fg'];
  if (f.kind === 'tool_error') return ['erro', clean(f.text), 'error'];
  if (f.kind === 'result') return ['fim', clean(f.text), 'fg'];
  if (f.kind === 'message') return ['msg', clean(f.text), 'fg'];
  return undefined;
}

/** Linhas `  │ <etiqueta> <texto>` das ações (as últimas `max`, ou todas). */
export function actionLines(app: App, a: AgentSnapshot, W: number, max = 2): Line[] {
  const items = (app.feeds.get(a.id) ?? []).map(action).filter((x): x is NonNullable<typeof x> => !!x);
  const ap = app.approvals.find((x) => x.agentId === a.id) ?? app.reviewing.find((x) => x.agentId === a.id);
  if (ap) items.push(['pedido', clean(ap.shown.split('\n')[0]), 'warn']);
  return items.slice(-max).map(([tag, text, role]) =>
    line(fit([seg('  │ ', 'muted'), seg(tag.length >= 6 ? tag.slice(0, 6) : tag.padStart(6), 'muted'), seg(' '), seg(text, role)], W)),
  );
}

/** "+42 -7 em 3 arquivos" a partir do `git diff --stat`. */
export function statText(stat?: string): string | undefined {
  if (!stat) return undefined;
  const files = /(\d+) files? changed/.exec(stat)?.[1];
  if (!files) return undefined;
  const add = /(\d+) insertions?/.exec(stat)?.[1] ?? '0';
  const del = /(\d+) deletions?/.exec(stat)?.[1] ?? '0';
  return `+${add} -${del} em ${plural(Number(files), 'arquivo', 'arquivos')}`;
}

/** Texto do rodapé e papel (seção 4.3). */
export function footerText(app: App, a: AgentSnapshot, wide: boolean): [string, 'muted' | 'warn'] {
  const ap = app.approvals.some((x) => x.agentId === a.id);
  const m = app.merged.get(a.id);
  if (m) return [`Juntado em ${m.base} (${m.hash}). D apaga a branch.`, 'muted'];
  switch (a.status) {
    case 'running':
      if (ap) return [wide ? '! Esperando você aprovar este comando. Tecle a para ver.' : '! Esperando você aprovar. Tecle a.', 'warn'];
      if (app.reviewing.some((x) => x.agentId === a.id)) return ['Revisor de comandos analisando o pedido…', 'muted'];
      return [`agora: ${clean(a.activity) || '…'}`, 'muted'];
    case 'preparing':
      return [wide && a.isolated ? `Criando o worktree em .zagent/worktrees/${a.name}…` : 'Criando o worktree…', 'muted'];
    case 'queued': {
      const max = app.settings?.workers.maxConcurrent ?? 4;
      const n = app.agents.filter((x) => x.status === 'queued' && x.createdAt <= a.createdAt).length;
      return [wide ? `${n}º na fila. Rodam até ${max} agentes por vez, somando todas as abas.` : `${n}º na fila. Até ${max} por vez, todas as abas.`, 'muted'];
    }
    case 'waiting':
      return [`Espera terminar: ${(a.after ?? []).join(', ')}.`, 'muted'];
    case 'interrupted':
      return [wide ? 'Parou quando o zAgent fechou. r retoma, x arquiva.' : 'Parou quando o zAgent fechou. r retoma.', 'muted'];
    case 'skipped': {
      const bad = app.agents.find((x) => a.after?.includes(x.name) && (x.status === 'failed' || x.status === 'skipped' || x.status === 'stopped'));
      return [`Pulado: ${bad?.name ?? a.after?.[0] ?? 'uma etapa'} terminou com erro.`, 'muted'];
    }
    case 'stopped':
      return ['Parado por você. m manda nova instrução.', 'muted'];
    case 'failed': {
      const err = clean(a.error).replace(/^Saiu com código \d+[:.]?\s*/, '');
      if (a.exitCode === undefined || a.exitCode === null) return [err || 'Saiu com erro.', 'muted'];
      return [err ? `Saiu com código ${a.exitCode}: ${err}` : `Saiu com código ${a.exitCode}.`, 'muted'];
    }
    case 'done':
      return [statText(a.diffStat) ?? clean(a.result).slice(0, 200) ?? 'Pronto.', 'muted'];
  }
}

function elapsed(app: App, a: AgentSnapshot): string {
  if (!a.startedAt || a.status === 'queued' || a.status === 'waiting' || a.status === 'skipped') return '';
  return fmtTime((a.endedAt ?? app.now()) - a.startedAt);
}

function badges(app: App, a: AgentSnapshot): Seg[] {
  const out: Seg[] = [];
  const add = (t: string, r: 'warn' | 'ok' | 'accent') => out.push(...(out.length ? [seg('  ')] : []), seg(t, r));
  if (app.approvals.some((x) => x.agentId === a.id) && a.status === 'running') add('! aprovar', 'warn');
  if (!a.isolated) add('sem isolamento', 'warn');
  if (app.merged.has(a.id)) add('juntado', 'ok');
  if (a.role === 'reviewer') add('integração', 'accent');
  return out;
}

const counts = (a: AgentSnapshot) => [a.toolCalls ? plural(a.toolCalls, 'ação', 'ações') : '', a.tokensOut ? fmtTok(a.tokensOut) : ''].filter(Boolean).join('  ');

/** Cabeça do card: compacta (< 72) ou larga, com fundo `selection` no escolhido. */
export function cardHead(app: App, a: AgentSnapshot, W: number, selected: boolean): Line {
  const st = STATUS[a.status];
  const t = elapsed(app, a);
  const left: Seg[] = [selected ? seg('❯ ', 'accent') : seg('  '), seg(st.sym + ' ', st.role)];
  const right = badges(app, a);
  if (W < 72) {
    left.push(seg(clean(a.name), 'fg', { bold: true }), seg('  '), seg(st.label, st.role));
    if (t) left.push(seg('  ' + t, 'muted'));
  } else {
    left.push(seg((clean(a.name) + ' '.repeat(14)).slice(0, 14), 'fg', { bold: true }), seg((st.label + ' '.repeat(14)).slice(0, 14), st.role));
    left.push(seg((t + ' '.repeat(7)).slice(0, 7), 'muted'), seg(agentLabel(a.backend)), seg(a.model ? '  ' + clean(a.model) : '', 'muted'));
    const info: Seg[] = [];
    if (a.toolCalls || a.tokensOut) info.push(seg(counts(a), 'muted'));
    if (a.costUsd > 0) info.push(seg((info.length ? '  ' : '') + fmtCost(a.costUsd), 'muted'));
    right.unshift(...info, ...(info.length && right.length ? [seg('  ')] : []));
  }
  const l = spread(left, right, W - 1, selected ? 'selection' : undefined);
  return line([...l.segs, seg(' ')], selected ? 'selection' : undefined);
}

/** Rodapé: `  │ <texto>` e, à direita, contagem ou custo (compacto) ou a branch (largo). */
export function cardFoot(app: App, a: AgentSnapshot, W: number): Line {
  const wide = W >= 72;
  const [text, role] = footerText(app, a, wide);
  let right: Seg[] = [];
  if (wide) right = a.branch ? [seg(clean(a.branch), 'muted')] : [];
  else if (a.status === 'running' && !app.approvals.some((x) => x.agentId === a.id) && !app.reviewing.some((x) => x.agentId === a.id)) right = a.toolCalls || a.tokensOut ? [seg(counts(a), 'muted')] : [];
  else if ((a.status === 'done' || a.status === 'failed') && a.costUsd > 0 && !app.merged.has(a.id)) right = [seg(fmtCost(a.costUsd), 'muted')];
  const l = spread([seg('  │ ', 'muted'), seg(text, role)], right, W - 1);
  return line([...l.segs, seg(' ')]);
}

/** Card inteiro (escolhido): cabeça, até 2 ações e rodapé. */
export function cardFull(app: App, a: AgentSnapshot, W: number, selected: boolean): Line[] {
  return [cardHead(app, a, W, selected), ...actionLines(app, a, W), cardFoot(app, a, W)];
}
