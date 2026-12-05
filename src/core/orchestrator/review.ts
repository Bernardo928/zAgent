// Revisão do trabalho dos agentes: diff, prévia de merge, merge, apagar e limpeza de worktrees/branches.
// Sempre execFile com lista de argumentos (nunca shell) e nunca push.
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import type { CleanItem, CleanPlan, CleanResult, DiffResult, FileStat, MergePreview, MergeResult } from '../hub/api';
import { cleanForTerminal } from '../util/text';
import { git, gitIdentity, NO_HOOKS } from './git';

export const DIFF_LIMIT = 20_000;
const PREFIX = 'zagent/';

/** Só branches do zAgent (e nada que pareça uma opção do git). */
export function isZagentBranch(b: string | undefined): b is string {
  return !!b && b.startsWith(PREFIX) && !/\.\.|[\s~^:?*[\\]|@\{/.test(b);
}

/** +/- por arquivo do intervalo (`git diff --numstat`). Binário vira -1/-1. */
async function numstat(root: string, range: string): Promise<FileStat[]> {
  const out = await git(['diff', '--no-ext-diff', '--no-textconv', '--numstat', range, '--'], root);
  return out ? out.split('\n').map((l) => {
    const [a, d, ...p] = l.split('\t');
    return { path: cleanForTerminal(p.join('\t')), add: a === '-' ? -1 : Number(a), del: d === '-' ? -1 : Number(d) };
  }) : [];
}

/** Mudanças sem commit numa pasta (linhas do `git status --porcelain`, filtradas). */
export async function uncommitted(cwd: string | undefined): Promise<string[]> {
  if (!cwd || !existsSync(cwd)) return [];
  const out = await git(['status', '--porcelain'], cwd).catch(() => '');
  return out ? out.split('\n').filter(Boolean).map(cleanForTerminal) : [];
}

/** Diff `base...branch` (o que a branch mudou desde que saiu da base), filtrado e cortado. */
export async function agentDiff(root: string, base: string, branch: string, limit = DIFF_LIMIT, worktree?: string): Promise<DiffResult> {
  if (!isZagentBranch(branch)) throw new Error(`Branch inválida: ${branch}`);
  if (!/^[0-9a-f]{7,64}$/i.test(base)) throw new Error('Base do diff inválida.');
  const out = await git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', `${base}...${branch}`, '--'], root);
  const all = out ? out.split('\n') : [];
  const truncated = all.length > limit;
  return {
    text: cleanForTerminal(all.slice(0, limit).join('\n')),
    lines: all.length,
    truncated,
    base,
    branch,
    files: await numstat(root, `${base}...${branch}`),
    uncommitted: await uncommitted(worktree),
  };
}

/** Branch atual do projeto; null = HEAD solto. */
export async function currentBranch(root: string): Promise<string | null> {
  try {
    return await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], root);
  } catch {
    return null;
  }
}

/** Por que um merge não pode ser feito agora no projeto (undefined = pode). */
export async function mergeBlocker(root: string): Promise<string | undefined> {
  if (!(await currentBranch(root))) return 'o projeto está com HEAD solto (detached); troque para uma branch antes';
  const mergeHead = await git(['rev-parse', '--git-path', 'MERGE_HEAD'], root);
  if (existsSync(isAbsolute(mergeHead) ? mergeHead : join(root, mergeHead))) return 'já há um merge em andamento no projeto';
  if (await git(['status', '--porcelain', '--untracked-files=no'], root)) return 'o projeto tem mudanças não commitadas; commite ou guarde antes';
  return undefined;
}

export async function mergePreview(root: string, branch: string, worktree?: string): Promise<MergePreview> {
  if (!isZagentBranch(branch)) throw new Error(`Branch inválida: ${branch}`);
  const target = (await currentBranch(root)) ?? 'HEAD';
  const log = await git(['log', '--no-color', '--format=%h%x09%s', `HEAD..${branch}`, '--'], root);
  const commits = log ? log.split('\n').map((l) => {
    const [hash, ...rest] = l.split('\t');
    return { hash, subject: cleanForTerminal(rest.join('\t')) };
  }) : [];
  const files = (await git(['diff', '--no-ext-diff', '--name-only', `HEAD...${branch}`, '--'], root)).split('\n').filter(Boolean).map(cleanForTerminal);
  const stats = await numstat(root, `HEAD...${branch}`);
  const fileStats = files.map((f) => stats.find((s) => s.path === f) ?? { path: f, add: 0, del: 0 });
  return { target, branch, commits, files, fileStats, uncommitted: await uncommitted(worktree), blocked: await mergeBlocker(root) };
}

/** Merge da branch na branch atual do projeto. Conflito: desfaz (merge --abort) e lista os arquivos. */
export async function mergeInto(root: string, branch: string, message: string): Promise<MergeResult> {
  if (!isZagentBranch(branch)) return { ok: false, reason: `Branch inválida: ${branch}` };
  const blocked = await mergeBlocker(root);
  if (blocked) return { ok: false, reason: blocked };
  const target = (await currentBranch(root))!;
  try {
    await git([...NO_HOOKS, ...(await gitIdentity(root)), 'merge', '--no-ff', '--no-edit', '--no-verify', '-m', message, branch], root);
  } catch (e) {
    const conflicts = (await git(['diff', '--name-only', '--diff-filter=U'], root).catch(() => '')).split('\n').filter(Boolean);
    await git(['merge', '--abort'], root).catch(() => {});
    return conflicts.length
      ? { ok: false, reason: 'conflito: o merge foi desfeito', conflicts }
      : { ok: false, reason: (e as Error).message.split('\n')[0] };
  }
  return { ok: true, target, branch, commit: await git(['rev-parse', 'HEAD'], root) };
}

/** A branch já está contida no HEAD do projeto. */
export async function isMerged(root: string, branch: string): Promise<boolean> {
  try {
    await git(['merge-base', '--is-ancestor', branch, 'HEAD'], root);
    return true;
  } catch {
    return false;
  }
}

/** O caminho real está dentro de <projeto>/.zagent/ (nunca apaga nada fora dali). */
export function insideZagent(root: string, path: string): boolean {
  try {
    const base = realpathSync(join(root, '.zagent'));
    const real = realpathSync(path);
    const rel = relative(base, real);
    return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

async function worktrees(root: string): Promise<Map<string, string>> {
  await git(['worktree', 'prune'], root).catch(() => {});
  const map = new Map<string, string>();
  let path = '';
  for (const line of (await git(['worktree', 'list', '--porcelain'], root)).split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9);
    else if (line.startsWith('branch refs/heads/')) map.set(line.slice(18), path);
  }
  return map;
}

/** Apaga o worktree (se estiver dentro de .zagent/) e a branch. Branch não juntada exige `force`. */
export async function removeWork(root: string, branch: string, opts: { force?: boolean } = {}): Promise<void> {
  if (!isZagentBranch(branch)) throw new Error(`Só apago branches ${PREFIX}*: ${branch}`);
  if ((await currentBranch(root)) === branch) throw new Error('Essa é a branch atual do projeto; troque de branch antes.');
  const wt = (await worktrees(root)).get(branch);
  if (!opts.force && !(await isMerged(root, branch))) {
    throw new Error(`A branch ${branch} ainda não foi juntada; confirme para apagar mesmo assim.`);
  }
  if (wt) {
    if (!insideZagent(root, wt)) throw new Error(`O worktree ${wt} está fora de .zagent/; não vou apagar.`);
    const dirty = !!(await git(['status', '--porcelain'], wt).catch(() => ''));
    if (dirty && !opts.force) throw new Error(`O worktree ${wt} tem mudanças não salvas; confirme para apagar mesmo assim.`);
    await git(['worktree', 'remove', '--force', wt], root);
  }
  await git(['branch', '-D', branch], root);
}

/** Worktrees e branches zagent/* do projeto, juntadas ou não, com mudanças não salvas ou não. */
export async function cleanPlan(root: string, owners: Map<string, { agentId: string; active: boolean }> = new Map()): Promise<CleanPlan> {
  const target = (await currentBranch(root)) ?? 'HEAD';
  const wts = await worktrees(root);
  const refs = (await git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${PREFIX}`], root)).split('\n').filter(isZagentBranch);
  const items: CleanItem[] = [];
  for (const branch of refs) {
    const wt = wts.get(branch);
    const owner = owners.get(branch);
    const pending = await uncommitted(wt);
    items.push({
      branch,
      worktree: wt,
      merged: await isMerged(root, branch),
      dirty: pending.length > 0,
      commits: Number(await git(['rev-list', '--count', `HEAD..${branch}`], root).catch(() => '0')) || 0,
      uncommittedFiles: pending.length,
      active: owner?.active ?? false,
      agentId: owner?.agentId,
    });
  }
  return { target, items };
}

/** Aplica o plano: juntadas e limpas; com `force`, também não juntadas e com mudanças. Nunca agente ativo. */
export async function cleanApply(root: string, plan: CleanPlan, opts: { force?: boolean; ids?: string[] } = {}): Promise<CleanResult> {
  const removed: string[] = [];
  const kept: CleanResult['kept'] = [];
  for (const it of plan.items) {
    if (opts.ids && !opts.ids.includes(it.branch)) continue;
    let reason = '';
    if (it.active) reason = 'agente ativo';
    else if (!it.merged && !opts.force) reason = 'não juntada (use --force)';
    else if (it.dirty && !opts.force) reason = 'mudanças não salvas (use --force)';
    if (reason) {
      kept.push({ branch: it.branch, reason });
      continue;
    }
    try {
      await removeWork(root, it.branch, { force: true });
      removed.push(it.branch);
    } catch (e) {
      kept.push({ branch: it.branch, reason: (e as Error).message.split('\n')[0] });
    }
  }
  return { removed, kept };
}
