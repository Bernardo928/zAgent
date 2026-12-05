// npm test: compila cada test/unit/**/*.test.ts com esbuild e roda tudo com `node --test`.
//
// Convenção: um arquivo por área, test/unit/<area>.test.ts, com node:test e node:assert/strict.
// Os testes rodam com a pasta do projeto como diretório atual: use caminhos relativos a ela.
// Filtro opcional: `npm test -- orchestrator mcp` roda só os arquivos cujo caminho contém um dos termos.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const filter = process.argv.slice(2);
const files = readdirSync('test/unit', { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => join('test/unit', f))
  .filter((f) => !filter.length || filter.some((x) => f.includes(x)))
  .sort();
if (!files.length) {
  console.error('Nenhum teste encontrado em test/unit' + (filter.length ? ` para: ${filter.join(', ')}` : '') + '.');
  process.exit(1);
}

const out = mkdtempSync(join(tmpdir(), 'zagent-test-'));
let code = 1;
try {
  await build({
    entryPoints: files,
    outdir: out,
    outbase: 'test/unit',
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    sourcemap: 'inline',
    logLevel: 'warning',
    external: ['electron', 'node-pty'],
    // Dependências CommonJS empacotadas em ESM ainda chamam require() para módulos do Node.
    banner: { js: "import { createRequire as __zagentRequire } from 'node:module'; const require = __zagentRequire(import.meta.url);" },
  });
  const compiled = files.map((f) => join(out, relative('test/unit', f).replace(/\.ts$/, '.mjs')));
  const r = spawnSync(
    process.execPath,
    ['--enable-source-maps', '--test', '--test-reporter=spec', '--test-timeout=120000', ...compiled],
    { stdio: 'inherit' },
  );
  code = r.status ?? 1;
} finally {
  rmSync(out, { recursive: true, force: true });
}
process.exit(code);
