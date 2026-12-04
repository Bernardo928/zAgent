#!/usr/bin/env node
// API Anthropic falsa para testes e2e do zAgent: zero tokens e nenhuma rede externa.
//
// Serve `POST /v1/messages` no formato da Messages API, com e sem streaming SSE
// (message_start, ping, content_block_start/delta/stop, message_delta, message_stop),
// seguindo um roteiro de respostas. Assim o `claude` real roda de ponta a ponta:
// executa ferramentas de verdade (Bash etc.), passa pelos hooks e devolve os
// tool_result para cá, onde ficam gravados no log.
//
// Conferido com o Claude Code 2.1.335 (ver docs/pesquisa.md).
//
// Variáveis de ambiente:
//   FAKE_ANTHROPIC_SCRIPT     caminho do roteiro (JSON). Obrigatória. É relido a cada
//                             requisição, então um teste pode trocá-lo entre duas
//                             execuções do claude sem reiniciar o servidor.
//   FAKE_ANTHROPIC_LOG        arquivo JSONL onde cada requisição recebida é gravada
//                             (uma linha por requisição, com o corpo já em JSON e sem
//                             os cabeçalhos de credencial).
//   FAKE_ANTHROPIC_PORT       porta (padrão 0 = qualquer porta livre).
//   FAKE_ANTHROPIC_PORT_FILE  se definida, a porta escolhida é gravada neste arquivo.
//
// Ao começar a ouvir, escreve `{"port":N}` numa linha do stdout. Só escuta em 127.0.0.1.
//
// Como rodar o claude contra ele (sempre com ambiente limpo, nunca com credenciais reais;
// `env -i` impede que tokens do ambiente do teste vazem para o claude):
//   env -i PATH="$PATH" HOME=<tmp>/home CLAUDE_CONFIG_DIR=<tmp>/home/.claude \
//     ANTHROPIC_BASE_URL=http://127.0.0.1:<porta> ANTHROPIC_API_KEY=dummy \
//     CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CLAUDE_CODE_MAX_RETRIES=1 \
//     claude -p --output-format stream-json --verbose ...
//
// Formato do roteiro:
// {
//   "turns": [                          // uma resposta do "modelo" por item
//     { "text": "Vou rodar.",           // opcional: bloco de texto
//       "tool_use": { "name": "Bash", "input": { "command": "echo oi" } } },
//     { "tool_uses": [ {...}, {...} ] },// várias chamadas no mesmo turno (paralelas)
//     { "structured": { "veredito": "APROVA" } },  // saída do --json-schema
//     { "error": { "status": 400, "type": "invalid_request_error", "message": "..." } },
//     { "text": "Pronto.", "delay_ms": 2000 }      // espera antes de responder
//   ],
//   "conversations": [                  // opcional: outras conversas (ex.: subagente)
//     { "match": "SUBAGENTE-TESTE", "turns": [ ... ] }
//   ],
//   "aux": { "text": "ok" },            // resposta para requisições auxiliares
//   "after_end": "repeat_last"          // além do fim: "repeat_last" (padrão) ou "error"
// }
//
// Qual turno usar: o índice é o número de mensagens "assistant" já presentes em
// `messages`. A 1ª chamada (só a mensagem do usuário) usa turns[0]; depois de um
// tool_use + tool_result, a 2ª chamada usa turns[1], e assim por diante. Isso também
// funciona no --resume, porque o histórico inteiro volta na requisição.
//
// Qual conversa: se o texto da primeira mensagem do usuário contém o `match` de um item
// de `conversations`, valem os turnos dele. Serve para o subagente (Agent/Task), cuja
// primeira mensagem é o prompt que o agente principal escreveu.
//
// Principal x auxiliar: a requisição é "principal" quando traz ferramentas (`tools` não
// vazio). Com `--tools ""` o claude ainda manda `DeferredToolPlaceholder` e, com
// --json-schema, `StructuredOutput`, então o revisor também conta como principal.
// `"main_without_tools": true` força "principal" para todas. As demais recebem `aux`.
//
// Saída estruturada (--json-schema): o claude oferece a ferramenta `StructuredOutput`,
// com o schema como input_schema, e espera um tool_use dela. Um turno com
// `"structured": {...}` responde exatamente isso. Se o modelo responder só texto, o
// claude pede de novo ("[structured-output-enforce] ..."); se o objeto não casar com o
// schema, tenta 5 vezes e termina com `error_max_structured_output_retries`.
//
// Erros: um turno com `error` responde com o status e o corpo de erro da API. O claude
// repete as requisições em alguns casos (ex.: 400 é reenviado com menos cabeçalhos beta;
// 401/429/5xx seguem CLAUDE_CODE_MAX_RETRIES, padrão 10, com espera crescente). Como o
// número de mensagens "assistant" não muda, todas as repetições recebem o mesmo erro.

import { createServer } from 'node:http';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const scriptPath = process.env.FAKE_ANTHROPIC_SCRIPT;
if (!scriptPath) {
  console.error('FAKE_ANTHROPIC_SCRIPT não definida');
  process.exit(2);
}
const loadScript = () => JSON.parse(readFileSync(scriptPath, 'utf8'));
const logPath = process.env.FAKE_ANTHROPIC_LOG;

let seq = 0;
const nextId = (prefix) => `${prefix}_fake${String(++seq).padStart(4, '0')}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Grava uma linha no log de requisições. */
function log(entry) {
  if (!logPath) return;
  appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

/** Cabeçalhos sem credenciais (a chave é "dummy", mas o log não deve guardar nem isso). */
function safeHeaders(h) {
  const out = { ...h };
  for (const k of ['x-api-key', 'authorization', 'cookie']) if (k in out) out[k] = '<removido>';
  return out;
}

/** Texto da primeira mensagem do usuário (sem tool_result), para escolher a conversa. */
function firstUserText(body) {
  const first = (body.messages ?? []).find((m) => m.role === 'user');
  if (!first) return '';
  if (typeof first.content === 'string') return first.content;
  return (first.content ?? [])
    .filter((b) => b?.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

/** Nome da ferramenta de saída estruturada oferecida na requisição, se houver. */
function structuredToolName(body, script) {
  if (script.structured_tool) return script.structured_tool;
  const names = (Array.isArray(body.tools) ? body.tools : []).map((t) => t?.name ?? '');
  return names.find((n) => n === 'StructuredOutput') ?? names.find((n) => /structured/i.test(n));
}

/** Monta os blocos de conteúdo de um turno do roteiro. */
function contentFor(turn, body, script) {
  const blocks = [];
  if (turn.text) blocks.push({ type: 'text', text: turn.text });
  for (const t of [turn.tool_use, ...(turn.tool_uses ?? [])].filter(Boolean)) {
    blocks.push({ type: 'tool_use', id: nextId('toolu'), name: t.name, input: t.input ?? {} });
  }
  if (turn.structured !== undefined) {
    const name = structuredToolName(body, script);
    if (name) blocks.push({ type: 'tool_use', id: nextId('toolu'), name, input: turn.structured });
    else blocks.push({ type: 'text', text: JSON.stringify(turn.structured) });
  }
  if (!blocks.length) blocks.push({ type: 'text', text: '(roteiro vazio)' });
  return blocks;
}

/** Uso de tokens fictício: pequeno e estável. O claude só soma e mostra. */
function usage(body) {
  const approx = Math.max(1, Math.round(JSON.stringify(body.messages ?? []).length / 4));
  return { input_tokens: approx, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
}

function sendError(res, err) {
  res.writeHead(err.status ?? 400, { 'content-type': 'application/json', 'request-id': nextId('req') });
  res.end(
    JSON.stringify({
      type: 'error',
      error: { type: err.type ?? 'invalid_request_error', message: err.message ?? 'erro do roteiro' },
    }),
  );
}

/** Resposta sem streaming (`stream` ausente ou false). */
function sendJson(res, body, blocks) {
  const hasTool = blocks.some((b) => b.type === 'tool_use');
  res.writeHead(200, { 'content-type': 'application/json', 'request-id': nextId('req') });
  res.end(
    JSON.stringify({
      id: nextId('msg'),
      type: 'message',
      role: 'assistant',
      model: body.model ?? 'claude-fake',
      content: blocks,
      stop_reason: hasTool ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: usage(body),
    }),
  );
}

/** Resposta em SSE, na mesma sequência de eventos da API real. */
function sendStream(res, body, blocks) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'request-id': nextId('req'),
  });
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const u = usage(body);
  ev('message_start', {
    message: {
      id: nextId('msg'),
      type: 'message',
      role: 'assistant',
      model: body.model ?? 'claude-fake',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { ...u, output_tokens: 1 },
    },
  });
  ev('ping', {});
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } });
    } else {
      ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } });
    }
    ev('content_block_stop', { index });
  });
  const hasTool = blocks.some((b) => b.type === 'tool_use');
  ev('message_delta', {
    delta: { stop_reason: hasTool ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: u.output_tokens },
  });
  ev('message_stop', {});
  res.end();
}

async function handleMessages(req, res, body) {
  const script = loadScript();
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const isMain = tools.length > 0 || script.main_without_tools === true;
  const assistantCount = (body.messages ?? []).filter((m) => m.role === 'assistant').length;
  const conv = (script.conversations ?? []).find((c) => c.match && firstUserText(body).includes(c.match));
  const turns = conv?.turns ?? script.turns ?? [];

  let turn;
  if (!isMain) turn = script.aux ?? { text: 'ok' };
  else if (assistantCount < turns.length) turn = turns[assistantCount];
  else if (script.after_end === 'error') turn = { error: { status: 400, message: 'fim do roteiro' } };
  else turn = turns[turns.length - 1] ?? { text: 'fim do roteiro' };

  log({
    kind: isMain ? 'main' : 'aux',
    conversation: conv?.match ?? null,
    turn: isMain ? assistantCount : null,
    method: req.method,
    url: req.url,
    headers: safeHeaders(req.headers),
    body,
  });

  if (turn.delay_ms) await sleep(turn.delay_ms);
  if (turn.error) return sendError(res, turn.error);
  const blocks = contentFor(turn, body, script);
  if (body.stream) sendStream(res, body, blocks);
  else sendJson(res, body, blocks);
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = { _raw: raw.slice(0, 4000) };
    }
    const path = (req.url ?? '').split('?')[0];
    try {
      if (req.method === 'POST' && path === '/v1/messages/count_tokens') {
        log({ kind: 'count_tokens', method: req.method, url: req.url, headers: safeHeaders(req.headers), body });
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ input_tokens: 100 }));
      }
      if (req.method === 'POST' && path === '/v1/messages') return await handleMessages(req, res, body ?? {});
      // Qualquer outra rota: 200 genérico, anotada no log para saber o que o claude chama.
      log({ kind: 'other', method: req.method, url: req.url, headers: safeHeaders(req.headers), body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    } catch (e) {
      log({ kind: 'server_error', url: req.url, error: String(e?.stack ?? e) });
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'erro interno do servidor falso' } }));
    }
  });
});

server.listen(Number(process.env.FAKE_ANTHROPIC_PORT ?? 0), '127.0.0.1', () => {
  const { port } = server.address();
  if (process.env.FAKE_ANTHROPIC_PORT_FILE) writeFileSync(process.env.FAKE_ANTHROPIC_PORT_FILE, String(port));
  process.stdout.write(JSON.stringify({ port }) + '\n');
});

// Encerra limpo com SIGTERM/SIGINT (o teste mata o servidor no fim).
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
