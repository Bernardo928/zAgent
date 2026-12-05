// npm run test:e2e: compila e roda os testes ponta a ponta. A guarda e o agente principal usam o claude real contra a API falsa (zero tokens).
// Cada teste sai com 0 (passou), 77 (pulado: falta tmux, opencode, Electron ou tela) ou outro código (falhou).
// No Linux sem tela, o teste do desktop roda dentro do xvfb-run, se ele existir.
import { spawnSync } from 'node:child_process';

const has = (cmd, args = ['--version']) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }).status;

if (run(process.execPath, ['scripts/build.mjs']) !== 0) process.exit(1);

const tests = [
  ['CLI no tmux', 'test/cli-e2e.mjs'],
  ['coordenação entre agentes', 'test/coord-e2e.mjs'],
  ['hub: vários projetos, histórico, merge e limpeza', 'test/hub-e2e.mjs'],
  ['guarda (claude real + API falsa)', 'test/guard-e2e.mjs'],
  ['agente principal (claude real + API falsa)', 'test/main-real-e2e.mjs'],
  ['OpenCode', 'test/opencode-e2e.mjs'],
  ['desktop (Electron)', 'test/e2e.mjs'],
];
const needsXvfb = (file) => file === 'test/e2e.mjs' && process.platform === 'linux' && !process.env.DISPLAY && has('xvfb-run', ['--help']);

// ZAGENT_E2E_STRICT=1 (CI): guarda, agente principal e OpenCode não podem pular; pulado conta como falha.
const strict = process.env.ZAGENT_E2E_STRICT === '1';
const mustRun = new Set(['test/guard-e2e.mjs', 'test/main-real-e2e.mjs', 'test/opencode-e2e.mjs']);

const results = [];
for (const [name, file] of tests) {
  console.log(`\n=== ${name} (${file})`);
  const code = needsXvfb(file) ? run('xvfb-run', ['-a', process.execPath, file]) : run(process.execPath, [file]);
  const skipped = code === 77 ? (strict && mustRun.has(file) ? 'FALHOU (pulado no modo estrito)' : 'PULADO') : null;
  results.push([name, code === 0 ? 'passou' : skipped ?? `FALHOU (código ${code})`]);
}
console.log('\n=== Resumo');
for (const [name, r] of results) console.log(`${r.padEnd(18)} ${name}`);
process.exit(results.some(([, r]) => r.startsWith('FALHOU')) ? 1 : 0);
