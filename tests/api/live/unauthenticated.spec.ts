import { test, expect, request as playwrightRequest } from '@playwright/test';
import { LIVE_API_BASE_URL } from '../../../src/config/env.ts';
import { AuthMessages, MessageErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { knownGap } from '../../../src/helpers/report.ts';
import { unixSeconds } from '../../../src/helpers/signature.ts';

const GATES = `${LIVE_API_BASE_URL}/api/v1/gates`;
const JSON_ACCEPT = { accept: 'application/json' };

test.describe('Live api.sheepy.com without a token', { tag: [Tags.LIVE, Tags.SECURITY, Tags.SANDBOX_SAFE] }, () => {
  test('rejects requests that do not accept JSON with 406', async ({ request }) => {
    const response = await request.get(GATES, { headers: { accept: 'text/html' }, failOnStatusCode: false });
    expect(response.status()).toBe(406);
    expect(MessageErrorSchema.parse(await response.json())).toEqual({ message: AuthMessages.jsonOnly });
  });

  test('reports a missing timestamp before a missing token', async ({ request }) => {
    knownGap('a request with no auth headers at all is told its timestamp is invalid, not that the token is missing');
    const response = await request.get(GATES, { headers: JSON_ACCEPT, failOnStatusCode: false });
    expect(response.status()).toBe(401);
    expect(MessageErrorSchema.parse(await response.json())).toEqual({ message: AuthMessages.timestamp });
  });

  test('rejects an unknown token with a fresh timestamp', async ({ request }) => {
    const response = await request.get(GATES, {
      headers: { ...JSON_ACCEPT, 'x-timestamp': String(unixSeconds()), 'x-token': 'qa-unknown-token', 'x-signature': '0'.repeat(64) },
      failOnStatusCode: false,
    });
    expect(response.status()).toBe(401);
    expect(MessageErrorSchema.parse(await response.json())).toEqual({ message: AuthMessages.token });
  });

  test('rejects a timestamp outside the default 30 second window', async ({ request }) => {
    const response = await request.get(GATES, {
      headers: { ...JSON_ACCEPT, 'x-timestamp': String(unixSeconds() - 3600), 'x-token': 'qa-unknown-token', 'x-signature': '0'.repeat(64) },
      failOnStatusCode: false,
    });
    expect(response.status()).toBe(401);
    expect(MessageErrorSchema.parse(await response.json())).toEqual({ message: AuthMessages.timestamp });
  });

  test('401 uses the {message} envelope that the spec does not document', async ({ request }) => {
    knownGap('the spec documents only {data:{message}} errors and declares no 401 at all');
    const response = await request.get(GATES, { headers: JSON_ACCEPT, failOnStatusCode: false });
    const body = await response.json();
    expect(body).not.toHaveProperty('data');
    expect(MessageErrorSchema.safeParse(body).success).toBe(true);
  });

  test('exposes the documented 600 requests per minute limit', async ({ request }) => {
    const response = await request.get(GATES, { headers: JSON_ACCEPT, failOnStatusCode: false });
    expect(response.headers()['x-ratelimit-limit']).toBe('600');
    expect(Number(response.headers()['x-ratelimit-remaining'])).toBeLessThan(600);
  });

  test('sends HSTS with preload', async ({ request }) => {
    const response = await request.get(GATES, { headers: JSON_ACCEPT, failOnStatusCode: false });
    expect(response.headers()['strict-transport-security']).toMatch(/max-age=\d{8,}.*includeSubDomains.*preload/);
  });

  test('answers an unknown route with 404 in the same envelope', async ({ request }) => {
    const response = await request.get(`${LIVE_API_BASE_URL}/api/v1/qa-no-such-endpoint`, { headers: JSON_ACCEPT, failOnStatusCode: false });
    expect(response.status()).toBe(404);
    expect(MessageErrorSchema.parse(await response.json()).message).toContain('could not be found');
  });

  test('refuses plain HTTP as the docs promise', async () => {
    test.fail(true, 'http:// is answered with 301 to https, not refused: a client misconfigured with http has already sent X-Token and X-Signature in clear text');
    const context = await playwrightRequest.newContext({ maxRedirects: 0 });
    const response = await context.post('http://api.sheepy.com/api/v1/invoices', {
      headers: { ...JSON_ACCEPT, 'content-type': 'application/json' },
      data: '{"amount":10}',
      failOnStatusCode: false,
    });
    const status = response.status();
    await context.dispose();
    expect(status === 0 || status === 400 || status === 403 || status >= 500, `got ${status}`).toBe(true);
  });
});
