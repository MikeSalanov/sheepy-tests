import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { DataMessageErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { dec } from '../../../src/helpers/money.ts';

test.describe('Gates', { tag: [Tags.API, Tags.SANDBOX_SAFE] }, () => {
  test('lists crypto gates with explorer templates', async ({ sheepy }) => {
    const gates = await sheepy.getGatesAssertSchema200();
    expect(gates.map((gate) => gate.name)).toEqual(expect.arrayContaining(['bitcoin', 'ethereum', 'tethertrc20']));
    for (const gate of gates) {
      expect(gate.explorer_address_link).toContain('%address%');
      expect(gate.explorer_tx_link).toContain('%hash%');
      expect(dec(gate.withdrawal_min).lte(gate.withdrawal_max)).toBe(true);
    }
  });

  test('the same ticker on two networks are two gates', async ({ sheepy }) => {
    const usdt = (await sheepy.getGatesAssertSchema200()).filter((gate) => gate.ticker === 'USDT');
    expect(new Set(usdt.map((gate) => gate.network)).size).toBe(usdt.length);
    expect(usdt.length).toBeGreaterThanOrEqual(2);
  });

  test('memo gates declare it', async ({ sheepy }) => {
    const ripple = (await sheepy.getGatesAssertSchema200()).find((gate) => gate.name === 'ripple');
    expect(ripple?.memo).not.toBeNull();
  });
});

test.describe('Rates', { tag: [Tags.API, Tags.SANDBOX_SAFE] }, () => {
  test('a pair and its inverse multiply to one', async ({ sheepy }) => {
    const direct = await sheepy.getRateAssertSchema200({ from: 'BTC', to: 'EUR' });
    const inverse = await sheepy.getRateAssertSchema200({ from: 'EUR', to: 'BTC' });
    expect(dec(direct.rate).mul(inverse.rate).minus(1).abs().lt('1e-6')).toBe(true);
  });

  test('ticker case does not matter', async ({ sheepy }) => {
    const upper = await sheepy.getRateAssertSchema200({ from: 'ETH', to: 'EUR' });
    const lower = await sheepy.getRateAssertSchema200({ from: 'eth', to: 'eur' });
    expect(lower.rate).toBe(upper.rate);
  });

  for (const query of [{ from: 'BTC' }, { from: 'NOPE', to: 'EUR' }, {}]) {
    test(`rejects ${JSON.stringify(query)}`, async ({ sheepy }) => {
      await sheepy.assertError(Operations.rate(query as Record<string, string>), 400, DataMessageErrorSchema);
    });
  }
});

test.describe('Balance', { tag: [Tags.API, Tags.MONEY] }, () => {
  test.use({ accountSeed: { balances: { bitcoin: '0.5', tethertrc20: '250' } } });

  test('lists every gate with its precision', async ({ sheepy }) => {
    const balance = await sheepy.getBalanceAssertSchema200();
    expect(balance).toContainEqual({ gate: 'bitcoin', balance: '0.50000000' });
    expect(balance).toContainEqual({ gate: 'tethertrc20', balance: '250.000000' });
    expect(balance).toContainEqual({ gate: 'ethereum', balance: '0.00000000' });
  });
});
