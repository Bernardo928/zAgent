// Servidor MCP local que o Claude principal usa para abrir e acompanhar agentes paralelos.
// Escuta em 127.0.0.1 (no modo Container, também no gateway da rede do container, só para as rotas dos
// agentes) e exige um token aleatório gerado a cada execução do app.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { Orchestrator } from '../orchestrator/orchestrator';
import { isActive, type AgentSnapshot } from '../types';
import { tokenEquals } from '../util/secret';

/** Maior corpo de requisição aceito (o resto recebe 413). */
const MAX_BODY = 1024 * 1024;

export interface McpHandle {
  url: string;
  token: string;
  /** Porta do host MCP (a mesma no loopback e no gateway do container). */
  port: number;
  /** Abre as rotas /agent/<id> para a rede do container (ver McpHost.listen). */
  listen(host: string): Promise<void>;
  close(): void;
}

export interface McpOptions {
  /** Liga `POST /control/shutdown` (com o token principal): o agente principal saiu, feche o zAgent. */
  onShutdown?: () => void;
  /** Para onde vão os erros internos (a resposta 500 é genérica). Padrão: stderr. */
  log?: (msg: string) => void;
  /** Projeto deste servidor (no hub, cada projeto tem o seu). Padrão: 'default'. */
  projectId?: string;
  /**
   * Ferramentas extras do servidor MCP de cada agente paralelo (rota por agente).
   * A guarda registra aqui a ferramenta `aprovar`.
   */
  agentTools?: (server: McpServer, agent: AgentToolsCtx) => void;
}

/** O agente dono da rota MCP, como as ferramentas extras o enxergam. */
export interface AgentToolsCtx {
  projectId: string;
  id: string;
  name: string;
  cwd: string;
  isolated: boolean;
}

/** Lê o corpo inteiro, até MAX_BODY. null = passou do limite. */
function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) return void chunks.push(c);
      req.pause();
      resolve(null);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function report(a: AgentSnapshot, full: boolean): string {
  const lines = [
    `## ${a.name} (id ${a.id}) — ${a.status}`,
    `Tarefa: ${a.task}`,
    a.branch ? `Branch: ${a.branch}  ·  Pasta: ${a.cwd}` : `Pasta: ${a.cwd} (sem isolamento)`,
  ];
  if (a.diffStat) lines.push(`Mudanças: ${a.diffStat}`);
  if (a.costUsd) lines.push(`Custo: US$ ${a.costUsd.toFixed(4)} · ${a.turns} turnos · ${a.toolCalls} ferramentas`);
  if (isActive(a.status)) lines.push(`Agora: ${a.activity}`);
  if (a.result) lines.push('', full ? a.result : a.result.slice(0, 600));
  if (a.error) lines.push('', `Erro: ${a.error}`);
  return lines.join('\n');
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

function buildServer(orch: Orchestrator): McpServer {
  const server = new McpServer({ name: 'zagent', version: '0.3.1' });

  server.registerTool(
    'spawn_agents',
    {
      title: 'Abrir agentes paralelos',
      description:
        'Abre um ou mais agentes em paralelo (Claude Code ou OpenCode, conforme a configuração do zAgent). Cada um ganha um painel visível no zAgent, ' +
        'um git worktree próprio e uma branch própria. Retorna na hora com os ids; use wait_agents para esperar os resultados. ' +
        'Dê a cada agente uma tarefa completa (ele não vê esta conversa), com critério de pronto claro. ' +
        'Use "after" para criar etapas: o agente só começa quando os listados terminam, parte do código deles (as branches são juntadas) ' +
        'e recebe o resultado deles. Ex.: api → front (after: ["api"]) → testes (after: ["api","front"]). ' +
        'Se uma etapa falhar, as que dependem dela são puladas. Os agentes podem trocar avisos pelo quadro (board).',
      inputSchema: {
        agents: z
          .array(
            z.object({
              name: z.string().describe('Nome curto e único, ex.: "api", "testes-auth"'),
              task: z.string().describe('Instrução completa e autossuficiente para o agente'),
              isolate: z.boolean().optional().describe('Worktree próprio (padrão: configuração do app, normalmente true)'),
              after: z
                .array(z.string())
                .optional()
                .describe('Nomes dos agentes (deste pedido ou já abertos) que precisam terminar antes deste começar'),
            }),
          )
          .min(1)
          .max(12),
      },
    },
    async ({ agents }) => {
      const out = await orch.spawnMany(agents.map((a) => ({ ...a, origin: 'claude' as const })));
      return text(
        `Abri ${out.length} agente(s):\n` +
          out
            .map(
              (a) =>
                `- ${a.name} (id ${a.id})${a.branch ? ` na branch ${a.branch}` : ''}` +
                (a.after?.length ? ` — começa depois de: ${a.after.join(', ')}` : ''),
            )
            .join('\n') +
          '\n\nUse wait_agents para receber os resultados. Quando terminarem, integrate_agents junta tudo e roda um revisor.',
      );
    },
  );

  server.registerTool(
    'integrate_agents',
    {
      title: 'Juntar e verificar',
      description:
        'Junta as branches dos agentes concluídos numa branch NOVA de integração (a main não é tocada). ' +
        'Branches com conflito ficam de fora e são listadas. Com verify (padrão), abre um agente "revisor" nessa branch ' +
        'que roda build/testes, confere se as partes funcionam juntas e corrige só problemas de integração. ' +
        'Depois use wait_agents para o relatório do revisor e PERGUNTE ao usuário antes de fazer merge na main.',
      inputSchema: {
        ids: z.array(z.string()).optional().describe('Ids ou nomes. Vazio = todos os concluídos.'),
        verify: z.boolean().optional().describe('Abrir o agente revisor (padrão: true)'),
        instructions: z.string().optional().describe('Instruções extras para o revisor (ex.: comando de teste)'),
      },
    },
    async ({ ids, verify, instructions }) => {
      const r = await orch.integrate({ ids, verify, instructions });
      const lines = [
        `Branch de integração: ${r.branch}`,
        `Pasta: ${r.path}`,
        `Juntadas: ${r.merged.join(', ') || 'nenhuma'}`,
      ];
      if (r.conflicts.length) {
        lines.push('Com conflito (ficaram de fora):');
        for (const c of r.conflicts) lines.push(`- ${c.agent} (${c.branch}): ${c.files.join(', ') || 'arquivos não identificados'}`);
      }
      if (r.skipped.length) lines.push(`Ignorados (não concluídos): ${r.skipped.join(', ')}`);
      lines.push(
        r.reviewer
          ? `\nRevisor aberto: ${r.reviewer}. Use wait_agents com ["${r.reviewer}"] para o relatório.`
          : '\nSem revisor.',
      );
      lines.push(`Para levar para a main depois de aprovado: git merge --no-ff ${r.branch}`);
      return text(lines.join('\n'));
    },
  );

  server.registerTool(
    'board_post',
    {
      title: 'Mandar aviso no quadro',
      description: 'Publica um aviso no quadro compartilhado. Os agentes leem com board_read. Use para mudar o rumo de um agente em execução ou avisar todos.',
      inputSchema: {
        text: z.string().optional().describe('O aviso'),
        message: z.string().optional().describe('Igual a text (aceito por compatibilidade)'),
        to: z.string().optional().describe('Nome de um agente, ou "todos" (padrão)'),
      },
    },
    async ({ text: t, message, to }) => {
      const body = (t ?? message ?? '').trim();
      if (!body) throw new Error('Passe o aviso em "text".');
      const m = orch.post('principal', to ?? 'todos', body);
      return text(`Aviso #${m.seq} publicado para ${m.to}.`);
    },
  );

  server.registerTool(
    'board_read',
    {
      title: 'Ler o quadro',
      description: 'Mostra os avisos que os agentes trocaram no quadro (todos, ou só os novos para o principal).',
      inputSchema: { all: z.boolean().optional().describe('true = histórico completo; false (padrão) = só os novos para você') },
    },
    async ({ all }) => {
      const msgs = all ? orch.boardAll() : orch.readBoard('principal');
      if (!msgs.length) return text('Nenhum aviso novo.');
      return text(msgs.map((m) => `#${m.seq} ${m.from} → ${m.to}: ${m.text}`).join('\n'));
    },
  );

  server.registerTool(
    'wait_agents',
    {
      title: 'Esperar agentes',
      description:
        'Espera os agentes terminarem e devolve o resumo de cada um (status, resposta final, branch, mudanças). ' +
        'Se o tempo acabar antes, devolve o estado atual; chame de novo para continuar esperando.',
      inputSchema: {
        ids: z.array(z.string()).optional().describe('Ids ou nomes. Vazio = todos.'),
        timeout_seconds: z.number().int().min(5).max(1800).optional().describe('Padrão 600'),
      },
    },
    async ({ ids, timeout_seconds }) => {
      const res = await orch.waitFor(ids, (timeout_seconds ?? 600) * 1000);
      const pending = res.filter((a) => isActive(a.status)).length;
      return text(
        (pending ? `${pending} agente(s) ainda não terminaram. Chame wait_agents de novo.\n\n` : 'Todos terminaram.\n\n') +
          res.map((a) => report(a, true)).join('\n\n---\n\n'),
      );
    },
  );

  server.registerTool(
    'agent_status',
    {
      title: 'Status dos agentes',
      description: 'Lista todos os agentes e o que cada um está fazendo agora, sem esperar.',
      inputSchema: {},
    },
    async () => {
      const all = orch.list();
      return text(all.length ? all.map((a) => report(a, false)).join('\n\n') : 'Nenhum agente aberto.');
    },
  );

  server.registerTool(
    'agent_log',
    {
      title: 'Log de um agente',
      description: 'Últimas ações de um agente (comandos, arquivos, erros). Útil para entender uma falha.',
      inputSchema: { id: z.string(), last: z.number().int().min(1).max(200).optional() },
    },
    async ({ id, last }) => {
      const feed = orch.feed(id).slice(-(last ?? 40));
      if (!feed.length) return text(`Nada registrado para "${id}".`);
      return text(feed.map((f) => `[${f.kind}${f.tool ? ':' + f.tool : ''}] ${f.text}`).join('\n'));
    },
  );

  server.registerTool(
    'message_agent',
    {
      title: 'Mandar mensagem a um agente',
      description: 'Continua a sessão de um agente que já terminou, com uma nova instrução (ex.: corrigir algo).',
      inputSchema: { id: z.string(), message: z.string() },
    },
    async ({ id, message }) => {
      const a = orch.continueAgent(id, message);
      return text(`Mensagem enviada para ${a.name}. Use wait_agents para o resultado.`);
    },
  );

  server.registerTool(
    'stop_agent',
    {
      title: 'Parar agente',
      description: 'Para um agente em execução. O worktree e a branch continuam existindo.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      const a = orch.stop(id);
      return text(`${a.name}: ${a.status}`);
    },
  );

  return server;
}

/** Servidor restrito de cada agente paralelo: só o quadro de mensagens, com a identidade dele. */
function buildAgentServer(orch: Orchestrator, name: string): McpServer {
  const server = new McpServer({ name: 'zagent', version: '0.3.1' });
  const others = () =>
    orch
      .list()
      .filter((a) => a.name !== name)
      .map((a) => `${a.name} (${a.status})`)
      .join(', ') || 'nenhum';
  server.registerTool(
    'board_post',
    {
      title: 'Avisar outros agentes',
      description:
        'Publica um aviso curto no quadro do zAgent para os outros agentes que trabalham em paralelo. ' +
        'Use quando mudar algo que afeta os outros (tipos, nomes, rotas de API, formatos, arquivos compartilhados).',
      inputSchema: {
        text: z.string().max(2000).optional().describe('O aviso'),
        message: z.string().max(2000).optional().describe('Igual a text (aceito por compatibilidade)'),
        to: z.string().optional().describe('Nome de um agente, "principal", ou "todos" (padrão)'),
      },
    },
    async ({ text: t, message, to }) => {
      const body = (t ?? message ?? '').trim();
      if (!body) throw new Error('Passe o aviso em "text".');
      const m = orch.post(name, to ?? 'todos', body);
      return text(`Aviso #${m.seq} enviado para ${m.to}. Agentes agora: ${others()}.`);
    },
  );
  server.registerTool(
    'board_read',
    {
      title: 'Ler avisos',
      description: 'Lê os avisos novos do quadro do zAgent enviados a você ou a todos (de outros agentes ou do agente principal).',
      inputSchema: {},
    },
    async () => {
      const msgs = orch.readBoard(name);
      const head = `Você é "${name}". Outros agentes: ${others()}.`;
      if (!msgs.length) return text(`${head}\nNenhum aviso novo.`);
      return text(`${head}\n` + msgs.map((m) => `#${m.seq} de ${m.from} para ${m.to}: ${m.text}`).join('\n'));
    },
  );
  return server;
}

/** Um projeto servido pelo host MCP: o orquestrador, o token do agente principal e as opções. */
export interface McpProject {
  orch: Orchestrator;
  token: string;
  opts: McpOptions;
}

export interface McpHost {
  port: number;
  /**
   * Modo Container: aceita também `host` (o gateway da rede do container, ou host.docker.internal).
   * Por ele só passam as rotas /agent/<id> (token de um agente: quadro e `aprovar`), nunca /mcp nem /control.
   * Um IP abre outro listener na mesma porta; um nome só passa a ser aceito no cabeçalho Host.
   */
  listen(host: string): Promise<void>;
  close(): void;
}

/**
 * Host HTTP do MCP (127.0.0.1; no modo Container, também o gateway da rede do container, só para agentes). `lookup(null)` = rotas sem prefixo (/mcp, /agent/<id>, /control/shutdown);
 * `lookup(<id>)` = rotas do projeto /p/<id>/… (hub com vários projetos, cada um com token próprio).
 */
export async function startMcpHost(lookup: (projectId: string | null) => McpProject | undefined, log: (msg: string) => void): Promise<McpHost> {
  let port = 0;
  /** Endereços vistos de dentro dos containers: só rotas de agente. */
  const agentOnly = new Set<string>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Contra DNS rebinding (exigido pela especificação do MCP): só aceita o próprio endereço local
    // (e, no modo Container, o endereço do host visto do container, só para as rotas de agente).
    const local = [`127.0.0.1:${port}`, `localhost:${port}`];
    const fromContainer = [...agentOnly].map((h) => `${h}:${port}`);
    const host = req.headers.host ?? '';
    const origin = req.headers.origin;
    // Chegou por um listener que não é o loopback (o do gateway): é de container, valha o Host que vier.
    const onLoopback = /^(::ffff:)?127\./.test(req.socket.localAddress ?? '');
    const viaContainer = !onLoopback || fromContainer.includes(host);
    const allowed = viaContainer ? fromContainer : local;
    if (!allowed.includes(host) || (origin !== undefined && !allowed.some((h) => origin === `http://${h}`))) {
      res.writeHead(403).end('forbidden');
      return;
    }
    let url = req.url ?? '';
    if (viaContainer && !/^(\/p\/[a-z0-9-]{1,64})?\/agent\//.test(url)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const pm = /^\/p\/([a-z0-9-]{1,64})(\/.*)$/.exec(url);
    const project = lookup(pm ? pm[1] : null);
    if (!project) {
      res.writeHead(404).end();
      return;
    }
    if (pm) url = pm[2];
    const { orch, token, opts } = project;
    const auth = String(req.headers.authorization ?? '');
    // /agent/<id>: endpoint de um agente paralelo, com o token só dele (não abre agentes, só o quadro).
    const agentMatch = /^\/agent\/([a-z0-9]+)/.exec(url);
    let agentName: string | null = null;
    let agentCtx: AgentToolsCtx | null = null;
    if (agentMatch) {
      const rt = orch.agentByToken(agentMatch[1], auth.replace(/^Bearer /, ''));
      if (!rt) {
        res.writeHead(401).end('unauthorized');
        return;
      }
      agentName = rt.snap.name;
      agentCtx = { projectId: opts.projectId ?? 'default', id: rt.snap.id, name: rt.snap.name, cwd: rt.snap.cwd, isolated: rt.snap.isolated };
    } else {
      if (!tokenEquals(auth, `Bearer ${token}`)) {
        res.writeHead(401).end('unauthorized');
        return;
      }
      if (url === '/control/shutdown' && opts.onShutdown) {
        if (req.method !== 'POST') {
          res.writeHead(405, { Allow: 'POST' }).end();
          return;
        }
        res.writeHead(200).end('ok');
        setImmediate(opts.onShutdown);
        return;
      }
      if (!url.startsWith('/mcp')) {
        res.writeHead(404).end();
        return;
      }
    }
    if (req.method !== 'POST') {
      // Modo sem sessão: não há stream GET nem DELETE.
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const body = Number(req.headers['content-length']) > MAX_BODY ? null : await readBody(req);
    if (!body) {
      res.writeHead(413, { Connection: 'close' }).end('payload too large');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      res.writeHead(400).end('invalid json');
      return;
    }
    // Um servidor + transporte por requisição (modo stateless do SDK).
    const server = agentName ? buildAgentServer(orch, agentName) : buildServer(orch);
    if (agentCtx) opts.agentTools?.(server, agentCtx);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsed);
  }

  const http: Server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      // O detalhe fica só no log local; quem chamou recebe uma mensagem genérica.
      log(`zagent mcp: ${(e as Error)?.stack ?? String(e)}`);
      if (!res.headersSent) res.writeHead(500).end('internal error');
      else res.end();
    });
  });
  // Chamadas como wait_agents podem durar minutos.
  http.requestTimeout = 0;
  http.headersTimeout = 0;
  http.timeout = 0;

  await new Promise<void>((r) => http.listen(Number(process.env.ZAGENT_MCP_PORT) || 0, '127.0.0.1', r));
  port = (http.address() as AddressInfo).port;
  const extra = new Map<string, Promise<void>>();
  const extraServers: Server[] = [];
  const listen = (host: string): Promise<void> => {
    agentOnly.add(host);
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('127.')) return Promise.resolve();
    let p = extra.get(host);
    if (!p) {
      const s2 = createServer(http.listeners('request')[0] as Parameters<typeof createServer>[0]);
      s2.requestTimeout = 0;
      s2.headersTimeout = 0;
      s2.timeout = 0;
      extraServers.push(s2);
      p = new Promise<void>((res, rej) => {
        s2.once('error', rej);
        s2.listen(port, host, () => res());
      });
      p.catch(() => extra.delete(host));
      extra.set(host, p);
    }
    return p;
  };
  return {
    port,
    listen,
    close: () => {
      http.close();
      for (const s2 of extraServers) s2.close();
    },
  };
}

/** Um projeto só (desktop e monitor sem hub): rotas sem prefixo. */
export async function startMcpServer(orch: Orchestrator, opts: McpOptions = {}): Promise<McpHandle> {
  const token = randomBytes(24).toString('hex');
  const log = opts.log ?? ((msg: string) => process.stderr.write(msg + '\n'));
  const project: McpProject = { orch, token, opts };
  const host = await startMcpHost((id) => (id === null ? project : undefined), log);
  const url = `http://127.0.0.1:${host.port}/mcp`;
  orch.setMcpBase(url);
  return { url, token, port: host.port, listen: host.listen, close: host.close };
}
