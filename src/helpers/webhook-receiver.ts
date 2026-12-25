import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type WebhookDelivery = {
  url: string;
  rawBody: string;
  json: { type: string; timestamp: number; data: Record<string, unknown> };
  timestamp?: string;
  signature?: string;
  receivedAt: number;
  respondedWith: number;
};

export class WebhookReceiver {
  readonly deliveries: WebhookDelivery[] = [];
  private readonly server: http.Server;
  private readonly plannedStatuses: number[] = [];
  private path = '/webhooks/sheepy';

  constructor() {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const status = this.plannedStatuses.shift() ?? 200;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        this.deliveries.push({
          url: `${this.origin}${req.url ?? ''}`,
          rawBody,
          json: JSON.parse(rawBody),
          timestamp: req.headers['x-timestamp'] as string | undefined,
          signature: req.headers['x-signature'] as string | undefined,
          receivedAt: Date.now(),
          respondedWith: status,
        });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: status < 300 }));
      });
    });
  }

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return this;
  }

  async stop() {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get origin() {
    const { port } = this.server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  get url() {
    return `${this.origin}${this.path}`;
  }

  respondWith(...statuses: number[]) {
    this.plannedStatuses.push(...statuses);
  }

  ofType(type: string) {
    return this.deliveries.filter((delivery) => delivery.json.type === type);
  }
}
