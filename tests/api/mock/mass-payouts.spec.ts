import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { Addresses } from '../../../src/helpers/factories.ts';

const balanceOf = async (sheepy: { getBalanceAssertSchema200: () => Promise<Array<{ gate: string; balance: string }>> }, gate: string) =>
  (await sheepy.getBalanceAssertSchema200()).find((item) => item.gate === gate)!.balance;

const row = (amount = '10') => ({ gate: 'tethertrc20', amount, address: Addresses.tethertrc20(), memo: null });

test.describe('Mass payouts', { tag: [Tags.API, Tags.MONEY] }, () => {
  test.use({ accountSeed: { balances: { tethertrc20: '100', bitcoin: '0.01' } } });

  test('a valid batch creates one payout per row and reserves the total', async ({ sheepy }) => {
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [row('10'), row('20'), { gate: 'bitcoin', amount: '0.001', address: Addresses.bitcoin(), memo: null }] });
    expect(mass.status).toBe('pending');
    expect(mass.errors).toEqual([]);
    expect(mass.payouts.map((p) => p.amount)).toEqual(['10.000000', '20.000000', '0.00100000']);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('68.000000');
    expect(await balanceOf(sheepy, 'bitcoin')).toBe('0.00895000');
    expect(await sheepy.getMassPayoutAssertSchema200(mass.id)).toEqual(mass);
  });

  test('one invalid row rejects the whole batch and moves no money', async ({ sheepy }) => {
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [row('10'), { ...row('10'), address: 'not-an-address' }] });
    expect(mass.status).toBe('not_valid');
    expect(mass.payouts).toEqual([]);
    expect(mass.errors).toEqual([expect.objectContaining({ index: 1, column: 'address', value: 'not-an-address', error: true })]);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('100.000000');
  });

  test('row errors carry no reason text', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'spec: errors[].error is a boolean, so the merchant learns which cell is wrong but not why' });
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [row('1')] });
    expect(mass.errors[0]).toMatchObject({ column: 'amount', error: true });
    expect(Object.keys(mass.errors[0]!)).not.toContain('message');
  });

  test('the batch total is checked against the balance per gate', async ({ sheepy }) => {
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [row('50'), row('49')] });
    expect(mass.status).toBe('not_valid');
    expect(mass.errors.map((error) => [error.index, error.column])).toEqual([[0, 'amount'], [1, 'amount']]);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('100.000000');
  });

  test('batch status follows its payouts', async ({ sheepy, sheepyMock, account }) => {
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [row(), row()] });
    for (const payout of mass.payouts) for (const status of ['pending', 'confirming', 'done']) await sheepyMock.setPayoutStatus(account, payout.id, status);
    expect((await sheepy.getMassPayoutAssertSchema200(mass.id)).status).toBe('done');
    expect((await sheepy.getMassPayoutsAssertSchema200({ status: ['done'] })).map((m) => m.id)).toEqual([mass.id]);
  });

  test('the same batch sent twice pays twice', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'no idempotency key on POST /mass-payouts' });
    const body = { data: [row('10')] };
    await sheepy.postMassPayoutsAssertSchema200(body);
    await sheepy.postMassPayoutsAssertSchema200(body);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('78.000000');
  });

  test('list filters by recipient address', async ({ sheepy }) => {
    const target = row('10');
    const mass = await sheepy.postMassPayoutsAssertSchema200({ data: [target] });
    await sheepy.postMassPayoutsAssertSchema200({ data: [row('10')] });
    expect((await sheepy.getMassPayoutsAssertSchema200({ address: target.address })).map((m) => m.id)).toEqual([mass.id]);
  });

  for (const [title, body] of [['empty batch', { data: [] }], ['missing data', {}]] as const) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      await sheepy.assertError(Operations.createMassPayout(body), 422, ValidationErrorSchema);
    });
  }

  test('unknown batch is 404', async ({ sheepy }) => {
    await sheepy.assertError(Operations.massPayout('01JNOSUCHMASSPAYOUT000000'), 404, MessageErrorSchema);
  });
});
