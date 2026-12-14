// Fase 2 do modo Container: proxy de saída. O container fica numa rede interna do Docker (sem rota para
// fora); o único caminho é este proxy, que só abre túnel (CONNECT) para os hosts liberados.
import { createServer, type IncomingMessage } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';

export interface EgressProxy {
  port: number;
  close(): void;
}

/** "host:porta" do CONNECT (aceita [ipv6]:porta). null = malformado. */
export function parseTarget(s: string): { host: string; port: number } | null {
  const m = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+)):(\d{1,5})$/i.exec(s.trim());
  if (!m) return null;
  const port = Number(m[3]);
  if (port < 1 || port > 65535) return null;
  return { host: (m[1] ?? m[2]).toLowerCase(), port };
}

/**
 * Lista de liberados: "host" (porta 443) ou "host:porta". Sem curingas: cada nome tem de vir escrito.
 * Retorna a função que decide.
 */
export function allowList(entries: string[]): (host: string, port: number) => boolean {
  const set = new Set<string>();
  for (const e of entries) {
    const t = e.trim().toLowerCase();
    if (!t) continue;
    const p = parseTarget(t.includes(':') && !t.startsWith('[') ? t : `${t}:443`);
    if (p) set.add(`${p.host}:${p.port}`);
  }
  return (host, port) => set.has(`${host.toLowerCase()}:${port}`);
}

/** Host de uma URL (para liberar o ANTHROPIC_BASE_URL etc.). "host:porta"; null se não for http(s). */
export function hostOfUrl(u: string | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return null;
    return `${x.hostname.replace(/^\[|\]$/g, '')}:${x.port || (x.protocol === 'https:' ? 443 : 80)}`;
  } catch {
    return null;
  }
}

const deny = (sock: Socket, code: number, why: string) => {
  sock.end(`HTTP/1.1 ${code} ${why}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
};

/** Abre o proxy em `host` (o gateway da rede interna), porta livre. */
export function startEgressProxy(o: {
  host: string;
  allow: (host: string, port: number) => boolean;
  log?: (msg: string) => void;
}): Promise<EgressProxy> {
  const server = createServer((req, res) => {
    // Só túnel: HTTP aberto (GET http://…) passaria por fora da lista com cabeçalhos do agente.
    res.writeHead(405, { Connection: 'close' }).end('zagent: só CONNECT para hosts liberados\n');
    req.resume();
  });
  server.on('connect', (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on('error', () => {});
    const t = parseTarget(req.url ?? '');
    if (!t) return deny(client, 400, 'Bad Request');
    if (!o.allow(t.host, t.port)) {
      o.log?.(`zagent: rede do container bloqueou ${t.host}:${t.port}`);
      return deny(client, 403, 'Forbidden');
    }
    const up = connect({ host: t.host, port: t.port, family: isIP(t.host) || undefined });
    let open = false;
    up.setTimeout(30000, () => up.destroy());
    up.once('connect', () => {
      open = true;
      up.setTimeout(0);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
    // Depois do túnel aberto, o fluxo é TLS do agente: não dá para escrever uma resposta HTTP no meio.
    up.on('error', () => (open ? client.destroy() : deny(client, 502, 'Bad Gateway')));
    up.on('close', () => open && client.destroy());
    client.on('close', () => up.destroy());
  });
  server.on('clientError', (_e, sock) => sock.destroy());
  return new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(0, o.host, () => {
      server.off('error', rej);
      const addr = server.address();
      res({ port: typeof addr === 'object' && addr ? addr.port : 0, close: () => server.close() });
    });
  });
}
