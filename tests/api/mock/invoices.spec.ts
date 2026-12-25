import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { DataMessageErrorSchema, MessageErrorSchema, ValidationErrorSchema } from '../../../src/api/core/error.schemas.ts';
import { Operations } from '../../../src/api/sheepy/sheepy.service.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { invoiceRequest, uniqueRef } from '../../../src/helpers/factories.ts';
import { dec, decimalsOf } from '../../../src/helpers/money.ts';
import { createPayableInvoice, payInFull } from '../../../src/steps/invoice.steps.ts';

const balanceOf = async (sheepy: { getBalanceAssertSchema200: () => Promise<Array<{ gate: string; balance: string }>> }, gate: string) =>
  (await sheepy.getBalanceAssertSchema200()).find((item) => item.gate === gate)!.balance;

test.describe('Create invoice', { tag: [Tags.API, Tags.MONEY] }, () => {
  test('minimal invoice is new, expires in 15 minutes and has no payment currency yet', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200({ amount: '100.00' });
    expect(invoice.status).toBe('new');
    expect(invoice.url).toContain(invoice.id);
    expect(invoice.created_by).toBe('api');
    expect(invoice.amounts.invoice.original).toEqual({ currency: 'EUR', value: '100.00' });
    expect(invoice.amounts.invoice.payment).toEqual({ currency: null, value: null });
    expect(invoice.payment.address).toBeNull();
    expect(invoice.expires_in).toBeGreaterThan(14 * 60 * 1000);
    expect(invoice.expires_in).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(Date.parse(invoice.expires_at) - Date.parse(invoice.created_at)).toBe(15 * 60 * 1000);
  });

  test('echoes merchant fields back unchanged', async ({ sheepy }) => {
    const request = invoiceRequest();
    const invoice = await sheepy.postInvoicesAssertSchema200(request);
    expect(invoice).toMatchObject({
      reference: request.reference,
      description: request.description,
      email: request.email,
      back_url: request.back_url,
      success_url: request.success_url,
    });
  });

  test('included service fee is taken from the merchant', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200({ amount: '100.00', settings: { service_fee: 'included' } });
    expect(invoice.amounts.requested.original.value).toBe('100.00');
    expect(invoice.amounts.final.original.value).toBe('99.00');
    expect(invoice.fees.service).toBe('1');
  });

  test('on_top service fee is added to what the customer pays', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200({ amount: '100.00', settings: { service_fee: 'on_top' } });
    expect(invoice.amounts.requested.original.value).toBe('101.00');
    expect(invoice.amounts.final.original.value).toBe('100.00');
  });

  test('payment amount is rounded up to the token precision', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200({ amount: '100.00', gate: 'tethertrc20' });
    const requested = invoice.amounts.requested.payment;
    expect(requested.currency).toBe('USDT');
    expect(decimalsOf(requested.value!)).toBe(6);
    const exact = dec(invoice.amounts.requested.original.value).div(invoice.rate!);
    expect(dec(requested.value!).gte(exact)).toBe(true);
    expect(dec(requested.value!).minus(exact).lt('0.000001')).toBe(true);
  });

  test('invoice in another currency is limited by its EUR equivalent', async ({ sheepy }) => {
    const usd = await sheepy.postInvoicesAssertSchema200({ amount: '1.20', settings: { currency: 'USD' } });
    expect(usd.invoice_currency).toBe('USD');
    const error = await sheepy.assertError(Operations.createInvoice({ amount: '1.10', settings: { currency: 'USD' } }), 422, ValidationErrorSchema);
    expect(error.errors.amount![0]).toContain('1 EUR');
  });

  for (const amount of ['1.00', '50000.00']) {
    test(`accepts the boundary amount ${amount} EUR`, async ({ sheepy }) => {
      expect((await sheepy.postInvoicesAssertSchema200({ amount })).amounts.invoice.original.value).toBe(amount);
    });
  }

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ['amount below 1 EUR', { amount: '0.99' }, 'amount'],
    ['amount above 50000 EUR', { amount: '50000.01' }, 'amount'],
    ['amount with three decimals', { amount: '10.001' }, 'amount'],
    ['negative amount', { amount: '-5' }, 'amount'],
    ['amount in exponent notation', { amount: '1e3' }, 'amount'],
    ['missing amount', {}, 'amount'],
    ['invalid email', { amount: '10', email: 'not-an-email' }, 'email'],
    ['relative back_url', { amount: '10', back_url: '/cart' }, 'back_url'],
    ['unknown customer', { amount: '10', customer_id: '01JUNKNOWNCUSTOMER0000000' }, 'customer_id'],
    ['unsupported gate', { amount: '10', gate: 'dogecoin' }, 'gate'],
    ['fiat gate', { amount: '10', gate: 'eur' }, 'gate'],
    ['underpaid over 99', { amount: '10', settings: { underpaid: 100 } }, 'settings.underpaid'],
    ['underpaid and underpaid_fixed together', { amount: '10', settings: { underpaid: 5, underpaid_fixed: 1 } }, 'settings.underpaid'],
    ['plain-http notification_url', { amount: '10', settings: { notification_url: 'http://merchant.example.com/hook' } }, 'settings.notification_url'],
    ['unknown fee type', { amount: '10', settings: { service_fee: 'customer' } }, 'settings.service_fee'],
    ['empty gates list', { amount: '10', settings: { gates: [] } }, 'settings.gates'],
  ];

  for (const [title, body, field] of invalid) {
    test(`rejects ${title}`, async ({ sheepy }) => {
      const error = await sheepy.assertError(Operations.createInvoice(body), 422, ValidationErrorSchema);
      expect(Object.keys(error.errors)).toContain(field);
    });
  }

  test('reports every invalid field at once', async ({ sheepy }) => {
    const error = await sheepy.assertError(Operations.createInvoice({ amount: '0', email: 'x', back_url: 'nope' }), 422, ValidationErrorSchema);
    expect(Object.keys(error.errors)).toEqual(expect.arrayContaining(['amount', 'email', 'back_url']));
    expect(error.message).toMatch(/and \d+ more error/);
  });
});

test.describe('Find invoices', { tag: [Tags.API] }, () => {
  test('lists newest first and filters by reference and status', async ({ sheepy }) => {
    const reference = uniqueRef('order');
    const first = await sheepy.postInvoicesAssertSchema200(invoiceRequest({ reference }));
    const second = await sheepy.postInvoicesAssertSchema200(invoiceRequest());
    expect((await sheepy.getInvoicesAssertSchema200()).map((invoice) => invoice.id).slice(0, 2)).toEqual([second.id, first.id]);
    expect((await sheepy.getInvoicesAssertSchema200({ reference })).map((invoice) => invoice.id)).toEqual([first.id]);
    expect(await sheepy.getInvoicesAssertSchema200({ status: ['done'] })).toEqual([]);
    expect(await sheepy.getInvoicesAssertSchema200({ status: ['new'], limit: 1 })).toHaveLength(1);
  });

  for (const limit of [0, 501]) {
    test(`limit=${limit} is rejected`, async ({ sheepy }) => {
      await sheepy.assertError(Operations.invoices({ limit }), 422, ValidationErrorSchema);
    });
  }

  test('an unknown status filter is rejected', async ({ sheepy }) => {
    await sheepy.assertError(Operations.invoices({ status: ['paid'] }), 422, ValidationErrorSchema);
  });

  test('get by id returns the same invoice', async ({ sheepy }) => {
    const created = await sheepy.postInvoicesAssertSchema200(invoiceRequest());
    const fetched = await sheepy.getInvoiceAssertSchema200(created.id);
    expect({ ...fetched, expires_in: 0 }).toEqual({ ...created, expires_in: 0 });
  });

  test('unknown id is 404', async ({ sheepy }) => {
    await sheepy.assertError(Operations.invoice('01JNOSUCHINVOICE000000000'), 404, MessageErrorSchema);
  });

  test("another merchant's invoice is invisible", async ({ sheepy, sheepyMock, serviceFor }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest());
    const other = serviceFor(await sheepyMock.createAccount());
    await other.assertError(Operations.invoice(invoice.id), 404, MessageErrorSchema);
    await other.assertError(Operations.invoiceAddress(invoice.id), 404, MessageErrorSchema);
    expect(await other.getInvoicesAssertSchema200({ id: invoice.id })).toEqual([]);
  });
});

test.describe('Invoice currency and address', { tag: [Tags.API] }, () => {
  test('currency can be chosen on a new invoice', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest());
    const updated = await sheepy.postInvoiceCurrencyAssertSchema200(invoice.id, 'bitcoin');
    expect(updated.payment).toMatchObject({ gate: 'bitcoin', currency: 'BTC', network: 'BTC', address: null });
    expect(updated.amounts.requested.payment.currency).toBe('BTC');
  });

  test('gate outside the invoice gates is rejected', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest({ settings: { gates: ['bitcoin'] } }));
    await sheepy.assertError(Operations.invoiceCurrency(invoice.id, { gate: 'ethereum' }), 422, ValidationErrorSchema);
  });

  test('address needs a currency first', async ({ sheepy }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest());
    await sheepy.assertError(Operations.invoiceAddress(invoice.id), 400, DataMessageErrorSchema);
  });

  test('address is assigned once and repeated calls return the same one', async ({ sheepy }) => {
    const invoice = await createPayableInvoice(sheepy, {}, 'ripple');
    expect(invoice.payment.address).toMatch(/^r/);
    expect(invoice.payment.memo).toMatch(/^\d+$/);
    const again = await sheepy.getInvoiceAddressAssertSchema200(invoice.id);
    expect(again.payment).toEqual(invoice.payment);
  });

  test('switching currency drops the address of the previous network', async ({ sheepy }) => {
    const invoice = await createPayableInvoice(sheepy, {}, 'tethertrc20');
    const switched = await sheepy.postInvoiceCurrencyAssertSchema200(invoice.id, 'tethererc20');
    expect(switched.payment.address).toBeNull();
    const reassigned = await sheepy.getInvoiceAddressAssertSchema200(invoice.id);
    expect(reassigned.payment.address).toMatch(/^0x[0-9a-f]{40}$/);
  });

  test('currency is frozen once a payment arrives', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    await sheepyMock.payInvoice(account, invoice.id, '1');
    await sheepy.assertError(Operations.invoiceCurrency(invoice.id, { gate: 'bitcoin' }), 400, DataMessageErrorSchema);
  });

  test('expired invoice gets no address', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest({ gate: 'bitcoin' }));
    await sheepyMock.expireInvoice(account, invoice.id);
    await sheepy.assertError(Operations.invoiceAddress(invoice.id), 400, DataMessageErrorSchema);
  });
});

test.describe('Invoice payment lifecycle', { tag: [Tags.API, Tags.MONEY, Tags.ASYNC, Tags.MOCK_ONLY] }, () => {
  test('exact payment goes confirming → done and credits the final amount', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    await payInFull(sheepyMock, account, invoice, false);
    const confirming = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect(confirming.status).toBe('confirming');
    expect(confirming.payment.txid).toHaveLength(1);
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('0.000000');
    await sheepyMock.confirmInvoice(account, invoice.id);
    const done = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect(done.status).toBe('done');
    expect(done.completed_at).not.toBeNull();
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe(done.amounts.final.payment.value);
  });

  test('partial payment waits for the rest', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    const requested = dec(invoice.amounts.requested.payment.value!);
    const half = requested.div(2).toDecimalPlaces(6);
    await sheepyMock.payInvoice(account, invoice.id, half.toFixed(6), { confirmed: true });
    const partial = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect(partial.status).toBe('partially_paid');
    expect(partial.amounts.paid.payment.value).toBe(half.toFixed(6));
    await sheepyMock.payInvoice(account, invoice.id, requested.minus(half).toFixed(6), { confirmed: true });
    const done = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect(done.status).toBe('done');
    expect(done.payment.txid).toHaveLength(2);
  });

  test('underpayment within the percent tolerance completes the invoice', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { underpaid: 5 } });
    const paid = dec(invoice.amounts.requested.payment.value!).mul('0.96').toDecimalPlaces(6);
    await sheepyMock.payInvoice(account, invoice.id, paid.toFixed(6), { confirmed: true });
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('done');
  });

  test('underpayment just outside the tolerance stays partially paid', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { underpaid: 5 } });
    const paid = dec(invoice.amounts.requested.payment.value!).mul('0.9499').toDecimalPlaces(6);
    await sheepyMock.payInvoice(account, invoice.id, paid.toFixed(6), { confirmed: true });
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('partially_paid');
  });

  test('fixed underpaid tolerance is in invoice currency', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { underpaid_fixed: 2 } });
    expect(invoice.settings.underpaid_fixed).toBe(2);
    const oneEuroShort = dec(invoice.amounts.requested.payment.value!).minus(dec(1).div(invoice.rate!)).toDecimalPlaces(6);
    await sheepyMock.payInvoice(account, invoice.id, oneEuroShort.toFixed(6), { confirmed: true });
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('done');
  });

  test('overpayment is held as overpaid until autocomplete', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { autocomplete_overpaid: true } });
    const paid = dec(invoice.amounts.requested.payment.value!).mul('1.1').toDecimalPlaces(6);
    await sheepyMock.payInvoice(account, invoice.id, paid.toFixed(6), { confirmed: true });
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('overpaid');
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('0.000000');
    await sheepyMock.expireInvoice(account, invoice.id);
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('done');
    expect(dec(await balanceOf(sheepy, 'tethertrc20')).gt(invoice.amounts.final.payment.value!)).toBe(true);
  });

  test('unpaid invoice expires', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    await sheepyMock.expireInvoice(account, invoice.id);
    const expired = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect(expired.status).toBe('expired');
    expect(expired.expires_in).toBeLessThan(0);
  });

  test('payment after expiry marks the invoice invalid and credits nothing', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    await sheepyMock.expireInvoice(account, invoice.id);
    await payInFull(sheepyMock, account, invoice);
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('invalid');
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe('0.000000');
  });

  test('partially paid invoice with autocomplete is completed on expiry', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { autocomplete: true } });
    await sheepyMock.payInvoice(account, invoice.id, '10', { confirmed: true });
    await sheepyMock.expireInvoice(account, invoice.id);
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('done');
    expect(dec(await balanceOf(sheepy, 'tethertrc20')).lt(10)).toBe(true);
  });

  test('a duplicate confirmation does not credit twice', async ({ sheepy, sheepyMock, account }) => {
    const invoice = await createPayableInvoice(sheepy);
    await payInFull(sheepyMock, account, invoice, false);
    await sheepyMock.confirmInvoice(account, invoice.id);
    const credited = await balanceOf(sheepy, 'tethertrc20');
    const repeat = await sheepy.raw({ method: 'GET', path: `/api/v1/invoices/${invoice.id}` });
    expect(repeat.status()).toBe(200);
    await sheepyMock.payInvoice(account, invoice.id, '1', { confirmed: true });
    expect(await balanceOf(sheepy, 'tethertrc20')).toBe(credited);
  });
});
