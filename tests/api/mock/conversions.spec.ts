import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { DataMessageErrorSchema, MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { dec } from '../../../src/helpers/money.ts';

const balances = async (sheepy: { getBalanceAssertSchema200: () => Promise<Array<{ gate: string; balance: string }>> }) =>
  Object.fromEntries((await sheepy.getBalanceAssertSchema200()).map((item) => [item.gate, item.balance]));

test.describe('Balance conversion', { tag: [Tags.API, Tags.MONEY] }, () => {
  test.use({ accountSeed: { balances: { tethertrc20: '1000', bitcoin: '0.01' } } });

  test('quote shows what will be received and the max', async ({ sheepy }) => {
    const quote = await sheepy.postConvertAmountsAssertSchema200({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '100' });
    expect(quote.max?.original).toEqual({ currency: 'USDT', value: '1000.000000' });
    expect(quote.to.original.currency).toBe('BTC');
    const gross = dec(100).mul(quote.rate);
    expect(dec(quote.to.original.value).plus(quote.fee.original.value).minus(gross).abs().lte('0.00000001')).toBe(true);
  });

  test('a quote moves no money', async ({ sheepy }) => {
    const before = await balances(sheepy);
    await sheepy.postConvertAmountsAssertSchema200({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '100' });
    expect(await balances(sheepy)).toEqual(before);
  });

  test('conversion debits the source and credits the net amount of the target', async ({ sheepy }) => {
    const conversion = await sheepy.postConvertAssertSchema200({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '100', comment: 'rebalance' });
    expect(conversion.description).toBe('rebalance');
    expect(conversion.from.amount.original.value).toBe('100.000000');
    expect(dec(conversion.to.net_amount.original.value).eq(dec(conversion.to.amount.original.value).minus(conversion.fee.amount.original.value))).toBe(true);
    const after = await balances(sheepy);
    expect(after.tethertrc20).toBe('900.000000');
    expect(dec(after.bitcoin!).eq(dec('0.01').plus(conversion.to.net_amount.original.value))).toBe(true);
    expect(await sheepy.getConversionAssertSchema200(conversion.id)).toEqual(conversion);
  });

  test('the whole balance can be converted, one unit more cannot', async ({ sheepy }) => {
    await sheepy.assertError(Operations.convert({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '1000.000001' }), 400, DataMessageErrorSchema);
    await sheepy.postConvertAssertSchema200({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '1000' });
    expect((await balances(sheepy)).tethertrc20).toBe('0.000000');
  });

  const invalid: Array<[string, Record<string, unknown>]> = [
    ['same gate', { gate_from: 'bitcoin', gate_to: 'bitcoin', amount: '0.001' }],
    ['zero amount', { gate_from: 'bitcoin', gate_to: 'ethereum', amount: '0' }],
    ['too many decimals', { gate_from: 'bitcoin', gate_to: 'ethereum', amount: '0.000000001' }],
    ['unknown gate', { gate_from: 'bitcoin', gate_to: 'doge', amount: '0.001' }],
  ];
  for (const [title, body] of invalid) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      await sheepy.assertError(Operations.convertAmounts(body), 422, ValidationErrorSchema);
      await sheepy.assertError(Operations.convert(body), 422, ValidationErrorSchema);
    });
  }

  test('unknown conversion id is 404', async ({ sheepy }) => {
    await sheepy.assertError(Operations.conversion('01JNOSUCHCONVERSION000000'), 404, MessageErrorSchema);
  });

  test.describe('without balance:convert', () => {
    test.use({ accountSeed: { permissions: [], balances: { tethertrc20: '100' } } });

    test('quote is allowed, conversion is forbidden', async ({ sheepy }) => {
      await sheepy.postConvertAmountsAssertSchema200({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '10' });
      await sheepy.assertError(Operations.convert({ gate_from: 'tethertrc20', gate_to: 'bitcoin', amount: '10' }), 403, DataMessageErrorSchema);
    });
  });
});
