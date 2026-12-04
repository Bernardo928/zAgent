// Build: compila a CLI, o processo principal do desktop, o preload e a interface com esbuild.
import { build, context } from 'esbuild';
import { chmodSync, cpSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist/renderer', { recursive: true });
const copy = () => {
  cpSync('src/desktop/renderer/index.html', 'dist/renderer/index.html');
  cpSync('src/desktop/renderer/styles.css', 'dist/renderer/styles.css');
  cpSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/renderer/xterm.css');
};

const node = {
  bundle: true, platform: 'node', format: 'cjs', target: 'node20', sourcemap: true,
  external: ['electron', 'node-pty'],
};
const configs = [
  { ...node, entryPoints: ['src/desktop/main.ts'], outfile: 'dist/main.js' },
  { ...node, entryPoints: ['src/desktop/preload.ts'], outfile: 'dist/preload.js' },
  { ...node, entryPoints: ['src/cli/index.ts'], outfile: 'dist/cli.js', external: [], banner: { js: '#!/usr/bin/env node' } },
  // Guarda de comandos: hook do Claude Code.
  { ...node, entryPoints: ['src/entries/guard-hook.ts'], outfile: 'dist/guard-hook.js', external: [] },
  // Guarda de comandos: plugin do OpenCode (ESM, carregado pelo próprio OpenCode).
  { ...node, entryPoints: ['src/entries/opencode-plugin.ts'], outfile: 'dist/opencode-plugin.js', format: 'esm', external: [] },
  { entryPoints: ['src/desktop/renderer/app.ts'], outfile: 'dist/renderer/app.js', bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', sourcemap: true },
];

copy();
if (watch) {
  for (const c of configs) await (await context(c)).watch();
  console.log('esbuild: observando mudanças…');
} else {
  await Promise.all(configs.map((c) => build(c)));
  chmodSync('dist/cli.js', 0o755);
  console.log('build ok');
}
