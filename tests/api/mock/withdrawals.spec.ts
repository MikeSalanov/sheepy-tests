import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';

test.describe('Fiat withdrawals', { tag: [Tags.API, Tags.MONEY] }, () => {
  test.use({
    accountSeed: {
      withdrawals: [
        { status: 'done', amount: '250', iban: 'LT601010012345678901', accountName: 'QA Test UAB' },
        { status: 'pending', amount: '100', iban: 'DE89370400440532013000' },
      ],
    },
  });

  test('lists withdrawals with fees that add up', async ({ sheepy }) => {
    const withdrawals = await sheepy.getWithdrawalsAssertSchema200();
    expect(withdrawals).toHaveLength(2);
    for (const w of withdrawals) {
      expect(w.currency).toBe('EUR');
      expect(Number(w.fees.total)).toBeCloseTo(Number(w.fees.network) + Number(w.fees.service), 2);
    }
  });

  test('filters by status and IBAN', async ({ sheepy }) => {
    const [pending] = await sheepy.getWithdrawalsAssertSchema200({ status: ['pending'] });
    expect(pending!.txid).toBeNull();
    expect((await sheepy.getWithdrawalsAssertSchema200({ iban: 'LT601010012345678901' })).map((w) => w.amount)).toEqual(['250.00']);
  });

  test('get by id and 404', async ({ sheepy }) => {
    const [first] = await sheepy.getWithdrawalsAssertSchema200();
    expect(await sheepy.getWithdrawalAssertSchema200(first!.id)).toEqual(first);
    await sheepy.assertError(Operations.withdrawal('01JNOSUCHWITHDRAWAL000000'), 404, MessageErrorSchema);
  });

  test('limit above 500 is rejected', async ({ sheepy }) => {
    await sheepy.assertError(Operations.withdrawals({ limit: 501 }), 422, ValidationErrorSchema);
  });

  test.describe('without withdrawal:get', () => {
    test.use({ accountSeed: { permissions: ['payout:get'] } });

    test('is forbidden', async ({ sheepy }) => {
      await sheepy.assertError(Operations.withdrawals(), 403, MessageErrorSchema);
    });
  });
});
