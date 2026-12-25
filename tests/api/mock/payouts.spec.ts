import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { DataMessageErrorSchema, MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { Addresses } from '../../../src/helpers/factories.ts';
import { dec } from '../../../src/helpers/money.ts';

const balanceOf = async (sheepy: { getBalanceAssertSchema200: () => Promise<Array<{ gate: string; balance: string }>> }, gate: string) =>
  (await sheepy.getBalanceAssertSchema200()).find((item) => item.gate === gate)!.balance;

const usdtPayout = (amount = '10') => ({ gate: 'tethertrc20', amount, address: Addresses.tethertrc20(), memo: null });

test.describe('Create payout', { tag: [Tags.API, Tags.MONEY] }, () => {
  test.use({ accountSeed: { balances: { tethertrc20: '100', ripple: '50' } } });

  test('reserves amount plus network fee', async ({ sheepy, sheepyMock, account }) => {
    const payout = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    expect(payout).toMatchObject({ status: 'new', gate: 'tethertrc20', currency: 'USDT', amount: '10.000000', network_fee: '1.000000', txid: null });
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('89.000000');
    expect((await sheepyMock.holds(account)).tethertrc20).toBe('11.000000');
  });

  test('done releases the hold without refund', async ({ sheepy, sheepyMock, account }) => {
    const payout = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    for (const status of ['pending', 'confirming', 'done']) await sheepyMock.setPayoutStatus(account, payout.id, status);
    const done = await sheepy.getPayoutAssertSchema200(payout.id);
    expect(done.status).toBe('done');
    expect(done.txid).toMatch(/^[0-9a-f]{64}$/);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('89.000000');
    expect((await sheepyMock.holds(account)).tethertrc20).toBe('0.000000');
  });

  for (const status of ['error', 'rejected']) {
    test(`${status} returns amount and fee to the balance`, async ({ sheepy, sheepyMock, account }) => {
      const payout = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
      await sheepyMock.setPayoutStatus(account, payout.id, status);
      expect(await balanceOf(sheepy, 'tethertrc20')).toBe('100.000000');
      expect((await sheepyMock.holds(account)).tethertrc20).toBe('0.000000');
    });
  }

  test('a finished payout cannot change status again', async ({ sheepy, sheepyMock, account, request }) => {
    const payout = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    await sheepyMock.setPayoutStatus(account, payout.id, 'rejected');
    const { env } = await import('../../../src/config/env.ts');
    const response = await request.post(`${env.mockBaseUrl}/__mock/payouts/${payout.id}/status`, { data: { apiKey: account.apiKey, status: 'done' } });
    expect(response.status()).toBe(400);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('100.000000');
  });

  test('exactly the available balance minus the fee can be paid out', async ({ sheepy }) => {
    await sheepy.postPayoutsAssertSchema200(usdtPayout('99'));
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('0.000000');
  });

  test('one unit above the available balance is rejected and nothing is reserved', async ({ sheepy, sheepyMock, account }) => {
    const error = await sheepy.assertError(Operations.createPayout(usdtPayout('99.000001')), 422, ValidationErrorSchema);
    expect(error.errors.amount![0]).toContain('exceeds');
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('100.000000');
    expect((await sheepyMock.holds(account)).tethertrc20).toBe('0.000000');
  });

  test('memo network requires a numeric memo', async ({ sheepy }) => {
    const address = Addresses.ripple();
    await sheepy.assertError(Operations.createPayout({ gate: 'ripple', amount: '10', address, memo: null }), 422, ValidationErrorSchema);
    await sheepy.assertError(Operations.createPayout({ gate: 'ripple', amount: '10', address, memo: 'abc' }), 422, ValidationErrorSchema);
    const payout = await sheepy.postPayoutsAssertSchema200({ gate: 'ripple', amount: '10', address, memo: '123456' });
    expect(payout.memo).toBe('123456');
  });

  test('memo is required in the body even when the network has none', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'spec: memo is required and nullable on POST /payouts, so non-memo networks must still send "memo": null' });
    const { memo: _memo, ...withoutMemo } = usdtPayout();
    const error = await sheepy.assertError(Operations.createPayout(withoutMemo), 422, ValidationErrorSchema);
    expect(Object.keys(error.errors)).toEqual(['memo']);
  });

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ['address of another network', { gate: 'tethertrc20', amount: '10', address: Addresses.ethereum(), memo: null }, 'address'],
    ['amount below the gate minimum', { gate: 'tethertrc20', amount: '4.99', address: Addresses.tethertrc20(), memo: null }, 'amount'],
    ['more decimals than the token', { gate: 'tethertrc20', amount: '10.0000001', address: Addresses.tethertrc20(), memo: null }, 'amount'],
    ['memo on a network without memo', { gate: 'tethertrc20', amount: '10', address: Addresses.tethertrc20(), memo: '1' }, 'memo'],
    ['gate with withdrawals disabled', { gate: 'litecoin', amount: '1', address: 'tltc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', memo: null }, 'gate'],
    ['fiat gate', { gate: 'eur', amount: '20', address: 'LT601010012345678901', memo: null }, 'gate'],
    ['conversion gates with pre-conversion disabled', { ...usdtPayout(), conversion_gates: ['bitcoin'], pre_conversion_enabled: false }, 'conversion_gates'],
    ['plain-http notification_url', { ...usdtPayout(), settings: { notification_url: 'http://merchant.example.com/hook' } }, 'settings.notification_url'],
  ];
  for (const [title, body, field] of invalid) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      const error = await sheepy.assertError(Operations.createPayout(body), 422, ValidationErrorSchema);
      expect(Object.keys(error.errors)).toContain(field);
    });
  }

  test('the same request sent twice creates two payouts', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'no idempotency key or unique client id on POST /payouts: a retry after a timeout pays the recipient twice' });
    const body = usdtPayout('10');
    const [first, second] = [await sheepy.postPayoutsAssertSchema200(body), await sheepy.postPayoutsAssertSchema200(body)];
    expect(first.id).not.toBe(second.id);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('78.000000');
  });
});

test.describe('Payout pre-conversion', { tag: [Tags.API, Tags.MONEY, Tags.MOCK_ONLY] }, () => {
  test.use({ accountSeed: { balances: { tethertrc20: '0', bitcoin: '0.01' } } });

  test('a shortfall is covered by converting from conversion_gates', async ({ sheepy }) => {
    const payout = await sheepy.postPayoutsAssertSchema200({ ...usdtPayout('50'), conversion_gates: ['bitcoin'] });
    expect(payout.conversion_id).not.toBeNull();
    const conversion = await sheepy.getConversionAssertSchema200(payout.conversion_id!);
    expect(conversion.reference).toEqual({ type: 'payout', id: payout.id });
    expect(dec(conversion.to.net_amount.original.value).gte('51')).toBe(true);
    expect(dec(await balanceOf(sheepy, 'bitcoin')).lt('0.01')).toBe(true);
  });

  test('without conversion gates the shortfall is rejected', async ({ sheepy }) => {
    await sheepy.assertError(Operations.createPayout(usdtPayout('50')), 422, ValidationErrorSchema);
    expect(await balanceOf(sheepy, 'bitcoin')).toBe('0.01000000');
  });
});

test.describe('Find payouts', { tag: [Tags.API] }, () => {
  test.use({ accountSeed: { balances: { tethertrc20: '100' } } });

  test('list filters by address and status, newest first', async ({ sheepy, sheepyMock, account }) => {
    const a = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    const b = await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    await sheepyMock.setPayoutStatus(account, a.id, 'rejected');
    expect((await sheepy.getPayoutsAssertSchema200()).map((p) => p.id)).toEqual([b.id, a.id]);
    expect((await sheepy.getPayoutsAssertSchema200({ address: a.address })).map((p) => p.id)).toEqual([a.id]);
    expect((await sheepy.getPayoutsAssertSchema200({ status: ['rejected'] })).map((p) => p.id)).toEqual([a.id]);
  });

  test('created_from takes a date, not a date-time', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'payouts and withdrawals filter by date, every other list by date-time' });
    await sheepy.postPayoutsAssertSchema200(usdtPayout('10'));
    const today = new Date().toISOString().slice(0, 10);
    expect(await sheepy.getPayoutsAssertSchema200({ created_from: today })).toHaveLength(1);
    await sheepy.assertError(Operations.payouts({ created_from: new Date().toISOString() }), 422, ValidationErrorSchema);
  });

  test('unknown payout is 404', async ({ sheepy }) => {
    await sheepy.assertError(Operations.payout('01JNOSUCHPAYOUT0000000000'), 404, MessageErrorSchema);
  });
});

test.describe('Validate address', { tag: [Tags.API, Tags.SANDBOX_SAFE] }, () => {
  const cases: Array<[string, Record<string, unknown>, boolean, boolean]> = [
    ['valid TRC20 address', { gate: 'tethertrc20', address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE' }, true, true],
    ['ERC20 address for TRC20', { gate: 'tethertrc20', address: '0x742d35cc6634c0532925a3b844bc9e7595f1e4da' }, false, true],
    ['XRP without memo', { gate: 'ripple', address: 'rEb8TK3gBgk5auZkwc6sHnwrGVJH8DuaLh' }, true, false],
    ['XRP with memo', { gate: 'ripple', address: 'rEb8TK3gBgk5auZkwc6sHnwrGVJH8DuaLh', memo: '42' }, true, true],
    ['memo on bitcoin', { gate: 'bitcoin', address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', memo: '1' }, true, false],
  ];
  for (const [title, body, addressValid, memoValid] of cases) {
    test(title, async ({ sheepy }) => {
      const result = await sheepy.postValidateAddressAssertSchema200(body as { gate: string; address: string });
      expect([result.address_is_valid, result.memo_is_valid]).toEqual([addressValid, memoValid]);
      expect(result.errors.length === 0).toBe(addressValid && memoValid);
    });
  }

  test('unknown gate is a validation error, not a result', async ({ sheepy }) => {
    await sheepy.assertError(Operations.validateAddress({ gate: 'solana', address: 'x' }), 422, ValidationErrorSchema);
  });

  test('validation needs no payout permission', async ({ sheepyMock, serviceFor }) => {
    const readonly = serviceFor(await sheepyMock.createAccount({ permissions: [] }));
    await readonly.postValidateAddressAssertSchema200({ gate: 'bitcoin', address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' });
  });

  test('wrong payout permission is a 403, not a validation error', async ({ sheepyMock, serviceFor }) => {
    const readonly = serviceFor(await sheepyMock.createAccount({ permissions: [] }));
    await readonly.assertError(Operations.createPayout({}), 403, DataMessageErrorSchema);
  });
});
