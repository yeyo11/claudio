import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Received {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
  /** The payload of the envelope's one item */
  payload: Record<string, unknown>;
}

export interface FakeIngest {
  dsn: string;
  received: Received[];
  /** How the next requests are answered; `hang` never answers */
  answer: { status: number; headers?: Record<string, string> } | 'hang';
  /** Requests that began, answered or not */
  begun: number;
  close: () => Promise<void>;
}

/** Sentry's ingest on loopback: no test of ours may send anything to the real one */
export async function fakeIngest(): Promise<FakeIngest> {
  const server = createServer((req, res) => {
    ingest.begun += 1;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (ingest.answer === 'hang') return;
      const body = Buffer.concat(chunks).toString();
      ingest.received.push({ url: req.url ?? '', headers: req.headers, body, payload: JSON.parse(body.split('\n')[2] ?? '{}') as Record<string, unknown> });
      res.writeHead(ingest.answer.status, ingest.answer.headers).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ingest: FakeIngest = {
    dsn: `http://key@127.0.0.1:${String((server.address() as AddressInfo).port)}/1`,
    received: [],
    answer: { status: 200 },
    begun: 0,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return ingest;
}
