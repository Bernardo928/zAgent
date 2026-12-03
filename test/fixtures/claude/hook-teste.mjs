#!/usr/bin/env node
// Hook PreToolUse de teste, para usar com fake-anthropic.mjs (não é a guarda do zAgent).
//
// Uso no arquivo passado ao `claude --settings`:
//   {"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[
//     {"type":"command","command":"node <caminho>/hook-teste.mjs <modo> <log.jsonl> [arquivo-de-decisao]",
//      "timeout":10,"onFailure":"block"}]}]}}
//
// Grava no <log.jsonl> o JSON recebido no stdin (uma linha por chamada) e responde conforme
// o modo:
//   allow | deny | ask   sempre essa decisão
//   deny-pattern         "deny" se o comando contém PERIGOSO-TESTE; senão "allow"
//   deny-or-pass         "deny" se contém PERIGOSO-TESTE; senão nenhuma decisão (fluxo normal)
//   defer-file           lê a decisão do [arquivo-de-decisao]; sem o arquivo, "defer"
//   sleep5               dorme 5 s e depois "allow" (para testar o "timeout" do hook)
//   exit2 | exit1        escreve o motivo no stderr e sai com esse código
//   none                 não escreve nada e sai com 0
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const [mode, logFile, decisionFile] = process.argv.slice(2);
const REASON = 'motivo X: comando recusado pelo hook de teste';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', async () => {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    input = { _raw: raw };
  }
  if (logFile) appendFileSync(logFile, JSON.stringify({ ts: new Date().toISOString(), mode, input }) + '\n');

  const command = String(input?.tool_input?.command ?? '');
  const decide = (decision, reason) =>
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
      }),
    );

  switch (mode) {
    case 'allow':
      return decide('allow', 'liberado pelo hook de teste');
    case 'deny':
      return decide('deny', REASON);
    case 'ask':
      return decide('ask', 'motivo ASK: o hook pediu confirmação');
    case 'deny-pattern':
      return command.includes('PERIGOSO-TESTE') ? decide('deny', REASON) : decide('allow', 'liberado pelo hook de teste');
    case 'deny-or-pass':
      if (command.includes('PERIGOSO-TESTE')) decide('deny', REASON);
      return;
    case 'defer-file': {
      const d = decisionFile && existsSync(decisionFile) ? readFileSync(decisionFile, 'utf8').trim() : 'defer';
      return decide(d, `decisão ${d} do teste`);
    }
    case 'sleep5':
      await new Promise((r) => setTimeout(r, 5000));
      return decide('allow', 'liberado depois de dormir');
    case 'exit2':
      process.stderr.write('motivo EXIT2: o hook saiu com código 2');
      process.exit(2);
    case 'exit1':
      process.stderr.write('motivo EXIT1: o hook saiu com código 1');
      process.exit(1);
    case 'none':
    default:
      return;
  }
});
