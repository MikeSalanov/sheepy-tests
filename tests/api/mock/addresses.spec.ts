import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { uniqueRef } from '../../../src/helpers/factories.ts';
import { dec } from '../../../src/helpers/money.ts';
import { verifyWebhookSignature } from '../../../src/helpers/signature.ts';

const newCustomer = (sheepy: { postCustomersAssertSchema200: (body: { email: string }) => Promise<{ id: string }> }) =>
  sheepy.postCustomersAssertSchema200({ email: `${uniqueRef('buyer')}@example.com` });

test.describe('Deposit addresses', { tag: [Tags.API] }, () => {
  test('customer deposit address belongs to the customer and is network-specific', async ({ sheepy }) => {
    const customer = await newCustomer(sheepy);
    const address = await sheepy.postAddressesAssertSchema200({ gate: 'tethererc20', type: 'customer_deposit', customer_id: customer.id, reference: 'wallet-1' });
    expect(address).toMatchObject({ gate: 'tethererc20', type: 'customer_deposit', customer_id: customer.id, reference: 'wallet-1', memo: null });
    expect(address.address).toMatch(/^0x[0-9a-f]{40}$/);
    expect(address.gates).toEqual(expect.arrayContaining(['ethereum', 'tethererc20']));
  });

  test('memo network returns a memo with the address', async ({ sheepy }) => {
    const customer = await newCustomer(sheepy);
    const address = await sheepy.postAddressesAssertSchema200({ gate: 'ripple', type: 'customer_deposit', customer_id: customer.id });
    expect(address.memo).toMatch(/^\d+$/);
  });

  test('each request issues a new address', async ({ sheepy }) => {
    const customer = await newCustomer(sheepy);
    const body = { gate: 'bitcoin', type: 'customer_deposit' as const, customer_id: customer.id };
    const [a, b] = [await sheepy.postAddressesAssertSchema200(body), await sheepy.postAddressesAssertSchema200(body)];
    expect(a.address).not.toBe(b.address);
  });

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ['customer deposit without customer', { gate: 'bitcoin', type: 'customer_deposit' }, 'customer_id'],
    ['customer deposit to a fiat gate', { gate: 'eur', type: 'customer_deposit', customer_id: 'x' }, 'gate'],
    ['merchant deposit in sandbox', { gate: 'bitcoin', type: 'merchant_deposit' }, 'type'],
    ['unknown type', { gate: 'bitcoin', type: 'personal' }, 'type'],
    ['unknown gate', { gate: 'solana', type: 'customer_deposit', customer_id: 'x' }, 'gate'],
  ];
  for (const [title, body, field] of invalid) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      const error = await sheepy.assertError(Operations.createAddress(body), 422, ValidationErrorSchema);
      expect(Object.keys(error.errors)).toContain(field);
    });
  }

  test('list filters by customer and pages with offset', async ({ sheepy }) => {
    const customer = await newCustomer(sheepy);
    const created = [];
    for (const gate of ['bitcoin', 'ethereum', 'tethertrc20']) {
      created.push(await sheepy.postAddressesAssertSchema200({ gate, type: 'customer_deposit', customer_id: customer.id }));
    }
    const all = await sheepy.getAddressesAssertSchema200({ customer_id: customer.id });
    expect(all.map((address) => address.id)).toEqual(created.map((address) => address.id).reverse());
    const page2 = await sheepy.getAddressesAssertSchema200({ customer_id: customer.id, limit: 2, offset: 2 });
    expect(page2.map((address) => address.id)).toEqual([created[0]!.id]);
    expect(await sheepy.getAddressesAssertSchema200({ gate: 'ripple' })).toEqual([]);
  });

  test('get by id and 404 for unknown', async ({ sheepy }) => {
    const customer = await newCustomer(sheepy);
    const address = await sheepy.postAddressesAssertSchema200({ gate: 'bitcoin', type: 'customer_deposit', customer_id: customer.id });
    expect(await sheepy.getAddressAssertSchema200(address.id)).toEqual(address);
    await sheepy.assertError(Operations.address('01JNOSUCHADDRESS000000000'), 404, MessageErrorSchema);
  });
});

test.describe('Deposits to a customer address', { tag: [Tags.API, Tags.MONEY, Tags.WEBHOOK, Tags.MOCK_ONLY] }, () => {
  test('credits the customer, not the merchant, net of the service fee', async ({ sheepy, sheepyMock, account }) => {
    const customer = await newCustomer(sheepy);
    const address = await sheepy.postAddressesAssertSchema200({ gate: 'tethertrc20', type: 'customer_deposit', customer_id: customer.id });
    await sheepyMock.deposit(account, address.id, '50');
    const after = await sheepy.getCustomerAssertSchema200(customer.id);
    expect(after.balances).toContainEqual(expect.objectContaining({ original: { currency: 'USDT', value: '49.500000' } }));
    expect((await sheepy.getBalanceAssertSchema200()).find((item) => item.gate === 'tethertrc20')!.balance).toBe('0.000000');
    const [deposit] = await sheepy.getCustomerTransactionsAssertSchema200(customer.id, { type: ['invoice'] });
    expect(deposit!.amounts.original.value).toBe('49.500000');
    const invoice = await sheepy.getInvoiceAssertSchema200(deposit!.reference.id!);
    expect(invoice).toMatchObject({ status: 'done', created_by: 'customer_deposit', customer_id: customer.id });
    expect(invoice.payment.address).toBe(address.address);
  });

  test('sends a signed new_deposit with the address and the invoice', async ({ sheepyMock, serviceFor, webhooks }) => {
    const account = await sheepyMock.createAccount({ notificationUrl: webhooks.url });
    const sheepy = serviceFor(account);
    const customer = await newCustomer(sheepy);
    const address = await sheepy.postAddressesAssertSchema200({ gate: 'bitcoin', type: 'customer_deposit', customer_id: customer.id });
    await sheepyMock.deposit(account, address.id, '0.01', 'f'.repeat(64));
    await expect.poll(() => webhooks.ofType('new_deposit').length).toBe(1);
    const [delivery] = webhooks.ofType('new_deposit');
    expect(verifyWebhookSignature(account.notificationSecret, delivery!)).toEqual({ ok: true });
    const data = delivery!.json.data as { address: { id: string }; invoice: { payment: { txid: string[] }; amounts: { paid: { payment: { value: string } } } } };
    expect(data.address.id).toBe(address.id);
    expect(data.invoice.payment.txid).toEqual(['f'.repeat(64)]);
    expect(dec(data.invoice.amounts.paid.payment.value).eq('0.01')).toBe(true);
  });
});
