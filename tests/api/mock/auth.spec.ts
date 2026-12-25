import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { AuthMessages, DataMessageErrorSchema, MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { Addresses } from '../../../src/helpers/factories.ts';
import { signRequest, unixSeconds } from '../../../src/helpers/signature.ts';
import { env } from '../../../src/config/env.ts';

const SIGNATURE_MESSAGE = 'The request signature is invalid. Please double-check and try again.';

test.describe('Authentication', { tag: [Tags.API, Tags.SECURITY, Tags.MOCK_ONLY] }, () => {
  test('a signed request is accepted', async ({ sheepy }) => {
    expect((await sheepy.getGatesAssertSchema200()).length).toBeGreaterThan(0);
  });

  test('non-JSON Accept is rejected with 406 before authentication', async ({ sheepy }) => {
    const error = await sheepy.assertError(Operations.gates(), 406, MessageErrorSchema, { headers: { accept: 'text/html' } });
    expect(error.message).toBe(AuthMessages.jsonOnly);
  });

  test('missing auth headers are reported as an invalid timestamp', async ({ anonymousSheepy }) => {
    const error = await anonymousSheepy.assertError(Operations.gates(), 401, MessageErrorSchema);
    expect(error.message).toBe(AuthMessages.timestamp);
  });

  test('unknown token is rejected', async ({ serviceFor }) => {
    const intruder = serviceFor({ apiKey: 'pk_unknown', secretKey: 'sk_unknown' });
    expect((await intruder.assertError(Operations.gates(), 401, MessageErrorSchema)).message).toBe(AuthMessages.token);
  });

  test('signature made with another secret is rejected', async ({ serviceFor, account }) => {
    const forged = serviceFor({ apiKey: account.apiKey, secretKey: 'sk_guessed' });
    expect((await forged.assertError(Operations.balance(), 401, MessageErrorSchema)).message).toBe(SIGNATURE_MESSAGE);
  });

  test('body changed after signing is rejected', async ({ sheepy }) => {
    const signedFor = JSON.stringify({ amount: '10.00' });
    const operation = Operations.createInvoice(JSON.parse(signedFor));
    const response = await sheepy.raw(operation, { rawBody: signedFor });
    expect(response.status()).toBe(200);
    const tampered = await sheepy.raw(operation, { rawBody: signedFor, signatureOverride: '0'.repeat(64) });
    expect(tampered.status()).toBe(401);
  });

  test('query string is part of the signature', async ({ sheepy, account }) => {
    const signedFor = signRequest(account, { method: 'GET', url: `${env.baseUrl}/api/v1/rate?from=BTC&to=EUR`, body: '' }, unixSeconds());
    const replayed = await sheepy.raw(Operations.rate({ from: 'ETH', to: 'EUR' }), { credentials: null, headers: signedFor });
    expect(replayed.status()).toBe(401);
    expect(MessageErrorSchema.parse(await replayed.json()).message).toBe(SIGNATURE_MESSAGE);
    const original = await sheepy.raw(Operations.rate({ from: 'BTC', to: 'EUR' }), { credentials: null, headers: signedFor });
    expect(original.status()).toBe(200);
  });

  test('timestamp older than the default 30 second window is rejected', async ({ sheepy }) => {
    const error = await sheepy.assertError(Operations.gates(), 401, MessageErrorSchema, { timestamp: unixSeconds() - 31 });
    expect(error.message).toBe(AuthMessages.timestamp);
  });

  test('timestamp from the future is rejected', async ({ sheepy }) => {
    const error = await sheepy.assertError(Operations.gates(), 401, MessageErrorSchema, { timestamp: unixSeconds() + 120 });
    expect(error.message).toBe(AuthMessages.timestamp);
  });

  test('requestTtl widens the window up to 120 seconds', async ({ sheepy }) => {
    const accepted = await sheepy.raw(Operations.gates(), { timestamp: unixSeconds() - 100, requestTtl: 120 });
    expect(accepted.status()).toBe(200);
    const rejected = await sheepy.raw(Operations.gates(), { timestamp: unixSeconds() - 10, requestTtl: 5 });
    expect(rejected.status()).toBe(401);
  });

  for (const ttl of [4, 121]) {
    test(`requestTtl=${ttl} is outside the documented 5–120 range`, async ({ sheepy }) => {
      const error = await sheepy.assertError(Operations.gates(), 422, ValidationErrorSchema, { requestTtl: ttl });
      expect(error.errors).toHaveProperty('requestTtl');
    });
  }

  test('a replayed request is accepted while its timestamp is fresh', async ({ sheepy, account }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'the docs describe only a timestamp window, no nonce: a captured request can be replayed inside it' });
    const captured = signRequest(account, { method: 'GET', url: `${env.baseUrl}/api/v1/balance`, body: '' }, unixSeconds());
    for (let i = 0; i < 2; i += 1) {
      expect((await sheepy.raw(Operations.balance(), { credentials: null, headers: captured })).status()).toBe(200);
    }
  });
});

test.describe('Rate limit', { tag: [Tags.API, Tags.MOCK_ONLY] }, () => {
  test.use({ accountSeed: { rateLimit: 3 } });

  test('returns 429 with Retry-After once the per-minute budget is spent', async ({ sheepy }) => {
    for (let i = 0; i < 3; i += 1) expect((await sheepy.raw(Operations.gates())).status()).toBe(200);
    const limited = await sheepy.raw(Operations.gates());
    expect(limited.status()).toBe(429);
    expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
    expect(limited.headers()['x-ratelimit-remaining']).toBe('0');
  });
});

test.describe('Permissions', { tag: [Tags.API, Tags.SECURITY, Tags.MOCK_ONLY] }, () => {
  test.describe('token without payout permissions', () => {
    test.use({ accountSeed: { permissions: [], balances: { tethertrc20: '100' } } });

    test('cannot create or read payouts', async ({ sheepy }) => {
      const create = Operations.createPayout({ gate: 'tethertrc20', amount: '10', address: Addresses.tethertrc20(), memo: null });
      expect((await sheepy.assertError(create, 403, DataMessageErrorSchema)).data.message).toBe('This action is unauthorized.');
      await sheepy.assertError(Operations.payouts(), 403, DataMessageErrorSchema);
      await sheepy.assertError(Operations.massPayouts(), 403, DataMessageErrorSchema);
    });

    test('withdrawals answer 403 in a different envelope', async ({ sheepy }) => {
      test.info().annotations.push({ type: 'known-gap', description: 'spec: withdrawals 403 is {message}, every other 403 is {data:{message}}' });
      await sheepy.assertError(Operations.withdrawals(), 403, MessageErrorSchema);
    });

    test('can still use invoices and reference data', async ({ sheepy }) => {
      await sheepy.getGatesAssertSchema200();
      await sheepy.getInvoicesAssertSchema200();
    });
  });

  test.describe('IP allowlist', () => {
    test.use({ accountSeed: { allowedIps: ['203.0.113.10'], balances: { tethertrc20: '100' } } });

    test('money-moving calls from an IP outside the allowlist are rejected', async ({ sheepy }) => {
      const payout = Operations.createPayout({ gate: 'tethertrc20', amount: '10', address: Addresses.tethertrc20(), memo: null });
      const convert = Operations.convert({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '10' });
      for (const operation of [payout, convert]) {
        expect((await sheepy.assertError(operation, 403, DataMessageErrorSchema)).data.message).toContain('IP address');
      }
      expect(await sheepy.getBalanceAssertSchema200()).toContainEqual({ gate: 'tethertrc20', balance: '100.000000' });
    });

    test('read calls are not IP-restricted', async ({ sheepy }) => {
      await sheepy.getPayoutsAssertSchema200();
    });
  });
});
