import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { DataMessageErrorSchema, MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { uniqueRef } from '../../../src/helpers/factories.ts';

const email = () => `${uniqueRef('buyer')}@example.com`;

test.describe('Customers', { tag: [Tags.API] }, () => {
  test('new customer starts with an empty balance', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email(), name: 'QA Buyer' });
    expect(customer).toMatchObject({ name: 'QA Buyer', balances: [], total_balance: { currency: 'EUR', value: '0.00' } });
  });

  test('email is unique per merchant, case-insensitively', async ({ sheepy }) => {
    const address = email();
    await sheepy.postCustomersAssertSchema200({ email: address });
    const error = await sheepy.assertError(Operations.createCustomer({ email: address.toUpperCase() }), 422, ValidationErrorSchema);
    expect(error.errors.email![0]).toContain('taken');
  });

  test('the same email can exist at another merchant', async ({ sheepy, sheepyMock, serviceFor }) => {
    const address = email();
    await sheepy.postCustomersAssertSchema200({ email: address });
    await serviceFor(await sheepyMock.createAccount()).postCustomersAssertSchema200({ email: address });
  });

  for (const [title, body] of [['missing email', {}], ['invalid email', { email: 'buyer@' }], ['too long name', { email: 'a@example.com', name: 'x'.repeat(256) }]] as const) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      await sheepy.assertError(Operations.createCustomer(body), 422, ValidationErrorSchema);
    });
  }

  test('list filters by email and name and pages with offset', async ({ sheepy }) => {
    const a = await sheepy.postCustomersAssertSchema200({ email: email(), name: 'Alice Tester' });
    const b = await sheepy.postCustomersAssertSchema200({ email: email(), name: 'Bob Tester' });
    expect((await sheepy.getCustomersAssertSchema200({ email: a.email })).map((c) => c.id)).toEqual([a.id]);
    expect((await sheepy.getCustomersAssertSchema200({ name: 'tester' })).map((c) => c.id)).toEqual([b.id, a.id]);
    expect((await sheepy.getCustomersAssertSchema200({ limit: 1, offset: 1 })).map((c) => c.id)).toEqual([a.id]);
  });

  test('get by id and 404', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    expect((await sheepy.getCustomerAssertSchema200(customer.id)).id).toBe(customer.id);
    await sheepy.assertError(Operations.customer('01JNOSUCHCUSTOMER00000000'), 404, MessageErrorSchema);
  });

  test.describe('without the recurring_payments permission', () => {
    test.use({ accountSeed: { permissions: ['payout:get'] } });

    test('every customer operation is forbidden', async ({ sheepy }) => {
      await sheepy.assertError(Operations.createCustomer({ email: email() }), 403, DataMessageErrorSchema);
      await sheepy.assertError(Operations.customers(), 403, DataMessageErrorSchema);
    });
  });
});

test.describe('Customer balance credit and debit', { tag: [Tags.API, Tags.MONEY] }, () => {
  test('credit then debit moves the balance and writes transactions', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    expect(await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '25.5', comment: 'bonus' })).toEqual([]);
    expect(await sheepy.postCustomerDebitAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '10' })).toEqual([]);
    const after = await sheepy.getCustomerAssertSchema200(customer.id);
    expect(after.balances).toContainEqual(expect.objectContaining({ original: { currency: 'USDT', value: '15.500000' } }));
    expect(after.total_balance.value).toBe('13.33');
    const transactions = await sheepy.getCustomerTransactionsAssertSchema200(customer.id);
    expect(transactions.map((tx) => [tx.type, tx.amounts.original.value])).toEqual([
      ['custom_minus', '10.000000'],
      ['custom_plus', '25.500000'],
    ]);
  });

  test('credit and debit answer an empty array instead of the new balance', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'spec: 200 response of credit/debit is [], so the caller cannot see the resulting balance or the transaction id' });
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    expect(await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'bitcoin', amount: '0.001' })).toEqual([]);
  });

  test('debit above the balance is rejected and changes nothing', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '5' });
    await sheepy.assertError(Operations.customerDebit(customer.id, { gate: 'tethertrc20', amount: '5.000001' }), 422, ValidationErrorSchema);
    expect(await sheepy.getCustomerTransactionsAssertSchema200(customer.id)).toHaveLength(1);
  });

  test('debit of the exact balance leaves zero', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '5' });
    await sheepy.postCustomerDebitAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '5' });
    expect((await sheepy.getCustomerAssertSchema200(customer.id)).balances).toEqual([]);
  });

  test('a retried credit is applied twice', async ({ sheepy }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'no idempotency key on credit/debit: a network retry of the same request doubles the credit' });
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    for (let i = 0; i < 2; i += 1) await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'tethertrc20', amount: '10' });
    expect((await sheepy.getCustomerTransactionsAssertSchema200(customer.id)).length).toBe(2);
  });

  const invalid: Array<[string, Record<string, unknown>]> = [
    ['zero amount', { gate: 'bitcoin', amount: '0' }],
    ['more decimals than the token', { gate: 'tethertrc20', amount: '1.0000001' }],
    ['fiat gate', { gate: 'eur', amount: '1' }],
    ['missing gate', { amount: '1' }],
  ];
  for (const [title, body] of invalid) {
    test(`rejects credit with ${title}`, async ({ sheepy }) => {
      const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
      await sheepy.assertError(Operations.customerCredit(customer.id, body), 422, ValidationErrorSchema);
    });
  }

  test('transactions filter by type and reject unknown types', async ({ sheepy }) => {
    const customer = await sheepy.postCustomersAssertSchema200({ email: email() });
    await sheepy.postCustomerCreditAssertSchema200(customer.id, { gate: 'bitcoin', amount: '0.1' });
    expect(await sheepy.getCustomerTransactionsAssertSchema200(customer.id, { type: ['payout'] })).toEqual([]);
    await sheepy.assertError(Operations.customerTransactions(customer.id, { type: ['gift'] }), 422, ValidationErrorSchema);
  });
});
