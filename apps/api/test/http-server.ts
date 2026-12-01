// A local HTTP server for worker tests, so checks never depend on the internet.
//   /status/<code>   responds with that status code
//   /slow/<ms>       responds 200 after <ms> milliseconds
//   /redirect        301 to /status/200
//   /redirect-loop   301 to itself (forever)
//   /redirect-to/<url-encoded location>   302 to that location (any host)
//   /chain/<n>       302 to /chain/<n-1>, and /chain/0 responds 200: n redirects in a row
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export interface TestServer {
  /** e.g. "http://127.0.0.1:54321" */
  url: string;
  /** Every request received, oldest first. */
  requests: {
    method: string;
    path: string;
    userAgent: string | undefined;
    headers: IncomingHttpHeaders;
    /** The raw body, e.g. a webhook's JSON. */
    body: string;
  }[];
  close(): Promise<void>;
}

export async function startTestServer(): Promise<TestServer> {
  const requests: TestServer['requests'] = [];

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = req.url ?? '/';
    let body = '';
    for await (const chunk of req) body += String(chunk);
    requests.push({
      method: req.method ?? '',
      path,
      userAgent: req.headers['user-agent'],
      headers: req.headers,
      body,
    });

    const status = /^\/status\/(\d{3})$/.exec(path);
    const slow = /^\/slow\/(\d+)$/.exec(path);
    const redirectTo = /^\/redirect-to\/(.+)$/.exec(path);
    const chain = /^\/chain\/(\d+)$/.exec(path);

    if (status) {
      res.writeHead(Number(status[1])).end();
    } else if (slow) {
      const timer = setTimeout(() => res.writeHead(200).end('finally'), Number(slow[1]));
      res.on('close', () => clearTimeout(timer));
    } else if (redirectTo) {
      res.writeHead(302, { location: decodeURIComponent(redirectTo[1]!) }).end();
    } else if (chain) {
      const left = Number(chain[1]);
      if (left === 0) res.writeHead(200).end();
      else res.writeHead(302, { location: `/chain/${left - 1}` }).end();
    } else if (path === '/redirect') {
      res.writeHead(301, { location: '/status/200' }).end();
    } else if (path === '/redirect-loop') {
      res.writeHead(301, { location: '/redirect-loop' }).end();
    } else {
      res.writeHead(404).end();
    }
  }

  const server = createServer((req, res) => void handle(req, res));

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        // Drop open connections (e.g. a /slow request) so close() doesn't wait for them.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A local URL where nothing is listening: the port was free a moment ago. */
export async function unusedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}
