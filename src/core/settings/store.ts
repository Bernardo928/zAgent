// Leitura e gravação de ~/.zagent/settings.json (só no nível do usuário: nunca num arquivo do projeto).
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeAtomic } from '../store/atomic';
import { secureDir } from '../util/secret';
import { migrateV1 } from './migrate';
import { validateSettings, type ZSettings } from './schema';

export const zagentHome = (): string => process.env.ZAGENT_HOME || join(homedir(), '.zagent');

export interface LoadedSettings {
  settings: ZSettings;
  warnings: string[];
}

/** Lê, migra (guardando o v1 em settings.v1.json) e valida. Sem arquivo: o padrão. */
export function loadSettings(home = zagentHome()): LoadedSettings {
  const file = join(home, 'settings.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return validateSettings({});
    const r = validateSettings({});
    r.warnings.unshift(`${file} ilegível (${(e as Error).message.split('\n')[0]}); usando o padrão`);
    return r;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && !('version' in raw)) {
    secureDir(home);
    const backup = join(home, 'settings.v1.json');
    if (!existsSync(backup)) copyFileSync(file, backup);
    const r = validateSettings(migrateV1(raw as Record<string, unknown>));
    writeAtomic(file, JSON.stringify(r.settings, null, 2) + '\n');
    r.warnings.unshift('configurações antigas convertidas para a versão 2 (cópia em settings.v1.json)');
    return r;
  }
  return validateSettings(raw);
}

/** Valida e grava (0600, atômico; pasta 0700). Devolve o que foi gravado. */
export function saveSettings(s: unknown, home = zagentHome()): LoadedSettings {
  const r = validateSettings(s);
  secureDir(home);
  writeAtomic(join(home, 'settings.json'), JSON.stringify(r.settings, null, 2) + '\n');
  return r;
}
