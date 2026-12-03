// Tokens: pastas e arquivos que só o seu usuário lê, e comparação em tempo constante.
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

/** Cria a pasta (se preciso) em 0700. Recusa link, arquivo ou pasta de outro usuário. */
export function secureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} não é uma pasta; não vou guardar tokens nela.`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`A pasta ${dir} pertence a outro usuário; não vou guardar tokens nela.`);
  }
  if (process.platform !== 'win32') chmodSync(dir, 0o700);
}

/** Grava um arquivo novo, só para o seu usuário. O que existia no caminho (até um link) é apagado antes. */
export function writeSecret(path: string, content: string, mode = 0o600): void {
  rmSync(path, { force: true });
  writeFileSync(path, content, { mode, flag: 'wx' });
}

/** Compara tokens sem que o tempo da resposta revele quantos caracteres batem. */
export function tokenEquals(a: string, b: string): boolean {
  const hash = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
}
