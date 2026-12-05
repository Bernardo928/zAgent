// dist/guard-hook.js: o hook PreToolUse (matcher Bash) que o Claude Code roda antes de cada comando.
// A decisão está em core/guard/hookConfig.ts; aqui só stdin, stdout e código de saída.
import { hookDecision } from '../core/guard/hookConfig';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  const r = hookDecision(raw, process.env);
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
});
