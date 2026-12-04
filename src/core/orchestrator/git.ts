// Operações git do zAgent: worktrees dos agentes, merges, commit automático e resumo do diff.
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Workspace } from '../backends/types';

const run = promisify(execFile);

/** Roda o git e devolve a saída sem os espaços das pontas. */
export const git = (args: string[], cwd: string) =>
  run('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 }).then((r) => r.stdout.trim());

/**
 * Sem hooks do repositório nos merges e commits do zAgent: o agente pode ter escrito um hook (ou mudado o
 * core.hooksPath) e ele rodaria fora da guarda, com as suas permissões.
 */
export const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

/** Se o repositório não tem nome/email do git, usa um genérico só para os commits do zAgent. */
export async function gitIdentity(cwd: string): Promise<string[]> {
  try {
    if ((await git(['config', 'user.email'], cwd)) && (await git(['config', 'user.name'], cwd))) return [];
  } catch { /* sem configuração */ }
  return ['-c', 'user.name=zAgent', '-c', 'user.email=zagent@localhost'];
}

/** Nome seguro para pasta e branch. */
export function slug(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24) || 'agente'
  );
}

/** Raiz do repositório, ou null se a pasta não está num repositório git (ou não há git). */
export async function repoRoot(cwd: string): Promise<string | null> {
  try {
    return await git(['rev-parse', '--show-toplevel'], cwd);
  } catch {
    return null;
  }
}

/** Cria `.zagent/worktrees/<dir>` numa branch nova `zagent/<dir>`, a partir do HEAD do projeto. */
/** Mantém `.zagent/` (worktrees e histórico) fora do `git status` do projeto, pelo info/exclude. */
export async function excludeZagent(top: string): Promise<void> {
  const commonDir = resolve(top, await git(['rev-parse', '--git-common-dir'], top));
  const exclude = join(commonDir, 'info', 'exclude');
  mkdirSync(join(commonDir, 'info'), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!current.split(/\r?\n/).includes('.zagent/')) appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}.zagent/\n`);
}

export async function createWorktree(top: string, dir: string): Promise<Workspace> {
  const base = await git(['rev-parse', 'HEAD'], top);
  await excludeZagent(top);

  const branch = `zagent/${dir}`;
  const path = join(top, '.zagent', 'worktrees', dir);
  mkdirSync(join(top, '.zagent', 'worktrees'), { recursive: true });
  await git(['worktree', 'add', '-b', branch, path, base], top);
  return { cwd: path, branch, baseRef: base, isolated: true };
}

/** Junta `branch` na pasta. Em conflito, desfaz o merge e devolve os arquivos em conflito. */
export async function mergeBranch(cwd: string, branch: string, message: string): Promise<{ ok: true } | { ok: false; files: string[] }> {
  try {
    await git([...NO_HOOKS, ...(await gitIdentity(cwd)), 'merge', '--no-ff', '--no-edit', '--no-verify', '-m', message, branch], cwd);
    return { ok: true };
  } catch {
    const files = (await git(['diff', '--name-only', '--diff-filter=U'], cwd).catch(() => '')).split('\n').filter(Boolean);
    await git(['merge', '--abort'], cwd).catch(() => {});
    return { ok: false, files };
  }
}

/** Commita o que o agente deixou sem commit, para a branch dele carregar todo o trabalho. true = commitou. */
export async function commitLeftovers(cwd: string, name: string): Promise<boolean> {
  if (!(await git(['status', '--porcelain'], cwd))) return false;
  await git(['add', '-A'], cwd);
  await git([...NO_HOOKS, ...(await gitIdentity(cwd)), 'commit', '-q', '--no-verify', '-m', `zagent(${name}): trabalho não commitado do agente`], cwd);
  return true;
}

/** Resumo das mudanças desde `baseRef`: linhas, arquivos novos fora do git e commits. */
export async function diffStat(cwd: string, baseRef: string): Promise<string | undefined> {
  try {
    const stat = await git(['diff', '--shortstat', baseRef], cwd);
    const untracked = (await git(['ls-files', '--others', '--exclude-standard'], cwd)).split('\n').filter(Boolean).length;
    const commits = await git(['rev-list', '--count', `${baseRef}..HEAD`], cwd);
    const parts = [stat || 'nenhuma mudança'];
    if (untracked) parts.push(`${untracked} arquivo(s) novo(s) fora do git`);
    if (commits !== '0') parts.push(`${commits} commit(s)`);
    return parts.join(' · ');
  } catch {
    return undefined; // worktree removido ou git indisponível: só não mostra o diff
  }
}
