// dist/opencode-plugin.js: plugin do OpenCode com a guarda de comandos (core/guard/opencodeGuard.ts).
// Só este export: o OpenCode trata cada função exportada como um plugin.
import { guardBefore } from '../core/guard/opencodeGuard';

export const ZagentGuard = async ({ directory }: { directory: string }) => ({
  'tool.execute.before': guardBefore(directory),
});
