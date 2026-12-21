import { createServer, type Server } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import type { Hono } from 'hono';

const PORT_SCAN_LIMIT = 100;

function isAddrInUse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'EADDRINUSE'
  );
}

export async function listenOnFreePort(
  app: Hono,
  host: string,
  startingPort: number,
): Promise<{ server: Server; port: number }> {
  if (!Number.isInteger(startingPort) || startingPort < 1 || startingPort > 65535) {
    throw new Error(`Invalid port: ${startingPort}`);
  }

  const server = createServer(getRequestListener(app.fetch.bind(app)));
  const lastPort = Math.min(startingPort + PORT_SCAN_LIMIT - 1, 65535);
  let port = startingPort;

  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.listen(port, host, onListening);
      });
      return { server, port };
    } catch (error) {
      if (!isAddrInUse(error) || port >= lastPort) {
        if (isAddrInUse(error)) {
          throw new Error(`No free port found from ${startingPort} through ${lastPort}`);
        }
        throw error;
      }
      port += 1;
    }
  }
}
