// A local HTTP server for worker tests, so checks never depend on the internet.
//   /status/<code>   responds with that status code
//   /slow/<ms>       responds 200 after <ms> milliseconds
//   /redirect        301 to /status/200
//   /redirect-loop   301 to itself (forever)
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface TestServer {
  /** e.g. "http://127.0.0.1:54321" */
  url: string;
  /** Every request received, oldest first. */
  requests: { method: string; path: string; userAgent: string | undefined }[];
  close(): Promise<void>;
}

export async function startTestServer(): Promise<TestServer> {
  const requests: TestServer['requests'] = [];

  const server = createServer((req: IncomingMessage, res) => {
    const path = req.url ?? '/';
    requests.push({ method: req.method ?? '', path, userAgent: req.headers['user-agent'] });

    const status = /^\/status\/(\d{3})$/.exec(path);
    const slow = /^\/slow\/(\d+)$/.exec(path);

    if (status) {
      res.writeHead(Number(status[1])).end();
    } else if (slow) {
      const timer = setTimeout(() => res.writeHead(200).end('finally'), Number(slow[1]));
      res.on('close', () => clearTimeout(timer));
    } else if (path === '/redirect') {
      res.writeHead(301, { location: '/status/200' }).end();
    } else if (path === '/redirect-loop') {
      res.writeHead(301, { location: '/redirect-loop' }).end();
    } else {
      res.writeHead(404).end();
    }
  });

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
