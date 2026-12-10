import http from 'http';
import net from 'net';
import { hostMatches, type PluginPermissions } from '@tipeline/utils';

/**
 * A plugin host's only way out to the network when it runs in the macOS sandbox
 * (apps/docs/internals/organization-trust.md, decision 4; plugin-permissions.md, stage 3).
 * The sandbox lets the host connect to this proxy and nowhere else; the host's `fetch`,
 * `http` and `https` use it through HTTP_PROXY / HTTPS_PROXY with NODE_USE_ENV_PROXY, and the
 * proxy lets through only the hosts the plugin declared. HTTPS goes through as a CONNECT
 * tunnel, so the proxy sees the host name but never the traffic.
 *
 * `network: "workflow"` (addresses the workflow gives it) and `"any"` let every host through:
 * that's what they declare.
 */

export class PluginEgressProxy {
  private server: http.Server;
  readonly ready: Promise<number>;
  private sockets = new Set<net.Socket>();
  /** Connections refused, newest last: Core adds them to the error of the step that failed. */
  private refusals: { at: number; message: string }[] = [];

  constructor(
    private readonly key: string,
    private readonly network: PluginPermissions['network']
  ) {
    this.server = http.createServer((req, res) => this.forward(req, res));
    this.server.on('connect', (req, socket: net.Socket, head) => this.tunnel(req, socket, head));
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.ready = new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => resolve((this.server.address() as net.AddressInfo).port));
    });
    this.server.unref();
  }

  /** Whether the plugin declared it connects to `host` (on `port`, when its declaration names one). */
  allows(host: string, port?: string): boolean {
    if (this.network === 'any' || this.network === 'workflow') return true;
    const name = host.toLowerCase().replace(/^\[|\]$/g, '');
    return this.network.some((pattern) => {
      const [patternHost, patternPort] = pattern.split(/:(?=\d+$)/);
      return hostMatches(patternHost, name) && (!patternPort || patternPort === port);
    });
  }

  private refusal(host: string) {
    const declared = Array.isArray(this.network) && this.network.length ? this.network.join(', ') : 'no hosts';
    const message = `${this.key} isn't allowed to connect to ${host}: it declared ${declared}`;
    this.refusals.push({ at: Date.now(), message });
    if (this.refusals.length > 20) this.refusals.shift();
    return message;
  }

  /** What was refused since `since` (ms), one line per host. */
  refusedSince(since: number): string[] {
    return [...new Set(this.refusals.filter((r) => r.at >= since).map((r) => r.message))];
  }

  private tunnel(req: http.IncomingMessage, socket: net.Socket, head: Buffer) {
    const target = req.url ?? '';
    const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(target);
    if (!match) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const [, host, port] = match;
    if (!this.allows(host, port)) {
      const message = this.refusal(host);
      console.warn(`[PluginEgressProxy] ${message}`);
      socket.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\n${message}`);
      return;
    }
    const upstream = net.connect(Number(port), host.replace(/^\[|\]$/g, ''), () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    // Either side going away ends the other, so no connection outlives its host.
    this.sockets.add(upstream);
    upstream.on('close', () => {
      this.sockets.delete(upstream);
      socket.destroy();
    });
    upstream.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    socket.on('close', () => upstream.destroy());
    socket.on('error', () => upstream.destroy());
  }

  /** Plain http:// requests come with the whole URL; forwarded as they are, host checked. */
  private forward(req: http.IncomingMessage, res: http.ServerResponse) {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    if (url.protocol !== 'http:') {
      res.writeHead(400).end('Only http:// goes through as a plain request');
      return;
    }
    if (!this.allows(url.hostname, url.port || '80')) {
      const message = this.refusal(url.hostname);
      console.warn(`[PluginEgressProxy] ${message}`);
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end(message);
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = http.request(url, { method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502).end(err.message);
      else res.destroy();
    });
    req.pipe(upstream);
  }

  close() {
    for (const socket of this.sockets) socket.destroy();
    this.server.close();
  }
}
