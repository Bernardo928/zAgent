// Workers órfãos: o hub morreu (SIGKILL, queda) e o processo do agente, num grupo próprio, ficou rodando.
// Ao reabrir, o histórico tem o pid e uma impressão digital do processo; só mata se ainda for o mesmo.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface ProcRef {
  pid: number;
  /** Impressão digital (comando + início do processo). Sem ela, nada é morto. */
  fp?: string;
}

/**
 * Impressão digital do processo: no Linux, hash da linha de comando (/proc/<pid>/cmdline) e do instante
 * de início (/proc/<pid>/stat); em outros sistemas, o início pelo `ps`. undefined = não dá para saber.
 */
export function fingerprint(pid: number): string | undefined {
  try {
    if (process.platform === 'linux') {
      const cmd = readFileSync(`/proc/${pid}/cmdline`);
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // O campo 22 (starttime) vem depois do nome entre parênteses, que pode ter espaços.
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return 'linux:' + createHash('sha256').update(cmd).update('\0' + start).digest('hex');
    }
    if (process.platform === 'win32') return undefined;
    const start = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim();
    return start ? 'ps:' + start : undefined;
  } catch {
    return undefined;
  }
}

/** Mata o grupo do processo se ele ainda é o mesmo (mesma impressão digital). true = mandou parar. */
export function killOrphan(p: ProcRef | undefined): boolean {
  if (!p?.fp || !Number.isInteger(p.pid) || p.pid <= 1 || process.platform === 'win32') return false;
  if (fingerprint(p.pid) !== p.fp) return false;
  const kill = (sig: NodeJS.Signals) => {
    try {
      process.kill(-p.pid, sig);
    } catch {
      try {
        process.kill(p.pid, sig);
      } catch { /* já saiu */ }
    }
  };
  kill('SIGTERM');
  setTimeout(() => {
    if (fingerprint(p.pid) === p.fp) kill('SIGKILL');
  }, 3000).unref();
  return true;
}
