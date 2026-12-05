// Trava do histórico: um hub por projeto grava; um segundo hub abre só para leitura.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

export interface LockInfo {
  hubId: string;
  pid: number;
}

/**
 * O processo existe e não é zumbi. Um hub morto (SIGKILL, OOM, phantom killer do Android) fica zumbi
 * enquanto o `zagent` que o lançou está preso no `tmux attach` e não o colhe: o kill(pid, 0) ainda dá certo.
 */
export const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return true; // sem /proc (macOS etc.): vale o kill
  }
};
const alive = pidAlive;

const read = (path: string): LockInfo | null => {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'));
    return typeof v?.hubId === 'string' && Number.isInteger(v?.pid) ? v : null;
  } catch {
    return null;
  }
};

/**
 * Tenta pegar a trava. true = é nossa (nova, já era nossa, ou a do dono morto/ilegível foi tomada).
 * false = outro hub vivo tem a trava.
 */
export function acquireLock(path: string, hubId: string): boolean {
  const me: LockInfo = { hubId, pid: process.pid };
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(path, JSON.stringify(me), { flag: 'wx', mode: 0o600 });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const cur = read(path);
    if (cur && cur.hubId === hubId) return true;
    if (cur && alive(cur.pid)) return false;
    // Dono morto ou arquivo quebrado: apaga e tenta de novo (o 'wx' resolve a corrida entre dois hubs).
    rmSync(path, { force: true });
  }
  return false;
}

/** Solta a trava, se ainda for nossa. */
export function releaseLock(path: string, hubId: string): void {
  if (read(path)?.hubId === hubId) rmSync(path, { force: true });
}
