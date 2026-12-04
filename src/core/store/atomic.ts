// Gravação atômica: grava num arquivo temporário ao lado e troca pelo rename (uma queda no meio
// deixa o arquivo antigo inteiro, nunca um pela metade).
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';

export function writeAtomic(path: string, content: string, mode = 0o600): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'wx', mode);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, path);
  } catch (e) {
    try {
      closeSync(fd);
    } catch { /* já fechado */ }
    rmSync(tmp, { force: true });
    throw e;
  }
}
