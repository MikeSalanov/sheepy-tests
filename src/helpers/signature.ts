import { createHmac, timingSafeEqual } from 'node:crypto';

export type SignatureInput = {
  timestamp: string | number;
  method: string;
  url: string;
  body: string;
};

export const signatureBase = ({ timestamp, method, url, body }: SignatureInput) =>
  `${timestamp}${method.toUpperCase()}${url}${body}`;

export const sign = (secret: string, input: SignatureInput) =>
  createHmac('sha256', secret).update(signatureBase(input)).digest('hex');

export const unixSeconds = (date: Date = new Date()) => Math.floor(date.getTime() / 1000);

export type SignedHeaders = {
  'x-token': string;
  'x-timestamp': string;
  'x-signature': string;
};

export const signRequest = (
  credentials: { apiKey: string; secretKey: string },
  request: { method: string; url: string; body: string },
  timestamp: number = unixSeconds(),
): SignedHeaders => ({
  'x-token': credentials.apiKey,
  'x-timestamp': String(timestamp),
  'x-signature': sign(credentials.secretKey, { timestamp, ...request }),
});

export type WebhookVerification = { ok: true } | { ok: false; reason: string };

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export const verifyWebhookSignature = (
  notificationSecret: string,
  delivery: { url: string; rawBody: string; timestamp?: string; signature?: string },
  nowSeconds: number = unixSeconds(),
): WebhookVerification => {
  const { url, rawBody, timestamp, signature } = delivery;
  if (!timestamp || !signature) return { ok: false, reason: 'missing signature headers' };
  if (!/^\d+$/.test(timestamp)) return { ok: false, reason: 'invalid timestamp' };
  if (Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: 'stale webhook' };
  const expected = Buffer.from(sign(notificationSecret, { timestamp, method: 'POST', url, body: rawBody }), 'hex');
  const received = Buffer.from(signature, 'hex');
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    return { ok: false, reason: 'signature mismatch' };
  }
  return { ok: true };
};
