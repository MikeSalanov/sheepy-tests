import { test, expect } from '@playwright/test';
import { report } from '../../src/helpers/report.ts';
import { sign, signRequest, verifyWebhookSignature } from '../../src/helpers/signature.ts';
import { Tags } from '../../src/constants/tags.ts';

const REQUEST_VECTOR = {
  secret: 'test-secret-key',
  timestamp: 1798185600,
  method: 'post',
  url: 'https://api.sheepy.com/api/v1/invoices?requestTtl=60',
  body: '{"amount":1000}',
  expected: 'ce5b9cb3f92384a4b7d4085fb7ed9035d374c5ca42434c62f2f04a818869e983',
};

const WEBHOOK_VECTOR = {
  secret: 'notification-secret',
  timestamp: '1798185600',
  url: 'https://merchant.example.com/webhooks/sheepy',
  rawBody: '{"type":"invoice_status_changed","timestamp":1798185600,"data":{}}',
  signature: '64d8145cf764f30c6b77658f1f31c9c1eef5bf6df2e961dc1aa2ae0434d522fa',
};

test.describe('Request signing', { tag: [Tags.UNIT, Tags.SECURITY] }, () => {
  test('matches the documented HMAC-SHA256 of timestamp + METHOD + URL + body', async () => {
    report.description('Reference value computed independently with openssl from the documented concatenation order');
    const { secret, timestamp, method, url, body, expected } = REQUEST_VECTOR;
    expect(sign(secret, { timestamp, method, url, body })).toBe(expected);
  });

  test('builds X-Token, X-Timestamp and X-Signature headers', async () => {
    const headers = signRequest(
      { apiKey: 'pk_test', secretKey: REQUEST_VECTOR.secret },
      { method: 'POST', url: REQUEST_VECTOR.url, body: REQUEST_VECTOR.body },
      REQUEST_VECTOR.timestamp,
    );
    expect(headers).toEqual({ 'x-token': 'pk_test', 'x-timestamp': '1798185600', 'x-signature': REQUEST_VECTOR.expected });
  });

  for (const [title, change] of [
    ['query string', { url: 'https://api.sheepy.com/api/v1/invoices' }],
    ['whitespace in the body', { body: '{"amount": 1000}' }],
    ['timestamp', { timestamp: REQUEST_VECTOR.timestamp + 1 }],
    ['host', { url: 'https://api.sheepy.dev/api/v1/invoices?requestTtl=60' }],
  ] as const) {
    test(`changes when the ${title} changes`, async () => {
      const { secret, expected, ...input } = REQUEST_VECTOR;
      expect(sign(secret, { ...input, ...change })).not.toBe(expected);
    });
  }
});

test.describe('Webhook signature verification', { tag: [Tags.UNIT, Tags.SECURITY, Tags.WEBHOOK] }, () => {
  const now = Number(WEBHOOK_VECTOR.timestamp) + 10;

  test('accepts a delivery signed with the notification secret', async () => {
    const { secret, ...delivery } = WEBHOOK_VECTOR;
    expect(verifyWebhookSignature(secret, delivery, now)).toEqual({ ok: true });
  });

  const rejected: Array<[string, Partial<typeof WEBHOOK_VECTOR>, string, number?]> = [
    ['missing signature', { signature: undefined as unknown as string }, 'missing signature headers'],
    ['tampered body', { rawBody: WEBHOOK_VECTOR.rawBody.replace('{}', '{"x":1}') }, 'signature mismatch'],
    ['another endpoint URL', { url: 'https://merchant.example.com/webhooks/other' }, 'signature mismatch'],
    ['wrong secret', { secret: 'other-secret' }, 'signature mismatch'],
    ['non-numeric timestamp', { timestamp: 'yesterday' }, 'invalid timestamp'],
    ['replayed after the tolerance window', {}, 'stale webhook', Number(WEBHOOK_VECTOR.timestamp) + 301],
  ];

  for (const [title, change, reason, at] of rejected) {
    test(`rejects ${title}`, async () => {
      const { secret, ...delivery } = { ...WEBHOOK_VECTOR, ...change };
      expect(verifyWebhookSignature(secret, delivery, at ?? now)).toEqual({ ok: false, reason });
    });
  }
});
