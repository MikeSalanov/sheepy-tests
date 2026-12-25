import { test, expect } from '../../../src/fixtures/api.fixtures.ts';
import { Tags } from '../../../src/constants/tags.ts';
import { verifyWebhookSignature } from '../../../src/helpers/signature.ts';
import { Addresses } from '../../../src/helpers/factories.ts';
import { createPayableInvoice, payInFull } from '../../../src/steps/invoice.steps.ts';

test.describe('Webhooks', { tag: [Tags.API, Tags.WEBHOOK, Tags.ASYNC, Tags.MOCK_ONLY] }, () => {
  test('each invoice status change is delivered once, signed and in order', async ({ sheepy, sheepyMock, account, webhooks }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { notification_url: webhooks.url } });
    await payInFull(sheepyMock, account, invoice, false);
    await sheepyMock.confirmInvoice(account, invoice.id);
    await expect.poll(() => webhooks.ofType('invoice_status_changed').length).toBe(2);
    const deliveries = webhooks.ofType('invoice_status_changed');
    const statuses = deliveries.map((delivery) => (delivery.json.data.invoice as { status: string }).status);
    expect(statuses).toEqual(['confirming', 'done']);
    for (const delivery of deliveries) {
      expect(verifyWebhookSignature(account.notificationSecret, delivery)).toEqual({ ok: true });
      expect((delivery.json.data.invoice as { id: string }).id).toBe(invoice.id);
    }
  });

  test('webhook body matches GET /invoices/{id}', async ({ sheepy, sheepyMock, account, webhooks }) => {
    const invoice = await createPayableInvoice(sheepy, { settings: { notification_url: webhooks.url } });
    await payInFull(sheepyMock, account, invoice);
    await expect.poll(() => webhooks.ofType('invoice_status_changed').length).toBe(1);
    const pushed = webhooks.deliveries[0]!.json.data.invoice as Record<string, unknown>;
    const pulled = await sheepy.getInvoiceAssertSchema200(invoice.id);
    expect({ ...pushed, expires_in: 0 }).toEqual({ ...pulled, expires_in: 0 });
  });

  test('a non-2xx answer is retried with a fresh signature and the same body', async ({ sheepy, sheepyMock, account, webhooks }) => {
    webhooks.respondWith(500, 503);
    const invoice = await createPayableInvoice(sheepy, { settings: { notification_url: webhooks.url } });
    await sheepyMock.expireInvoice(account, invoice.id);
    await expect.poll(() => webhooks.deliveries.length, { timeout: 5000 }).toBe(3);
    expect(webhooks.deliveries.map((delivery) => delivery.respondedWith)).toEqual([500, 503, 200]);
    expect(new Set(webhooks.deliveries.map((delivery) => delivery.rawBody)).size).toBe(1);
    for (const delivery of webhooks.deliveries) expect(verifyWebhookSignature(account.notificationSecret, delivery)).toEqual({ ok: true });
    const log = await sheepyMock.webhookLog(account);
    expect(log.map((attempt) => attempt.attempt)).toEqual([1, 2, 3]);
  });

  test('retries stop after the last attempt', async ({ sheepy, sheepyMock, account, webhooks }) => {
    webhooks.respondWith(500, 500, 500, 500, 500);
    const invoice = await createPayableInvoice(sheepy, { settings: { notification_url: webhooks.url } });
    await sheepyMock.expireInvoice(account, invoice.id);
    await expect.poll(() => webhooks.deliveries.length, { timeout: 5000 }).toBe(4);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(webhooks.deliveries).toHaveLength(4);
    expect((await sheepy.getInvoiceAssertSchema200(invoice.id)).status).toBe('expired');
  });

  test('a consumer must deduplicate: a redelivered event carries no delivery id', async ({ sheepy, sheepyMock, account, webhooks }) => {
    test.info().annotations.push({ type: 'known-gap', description: 'the docs say webhooks can be redelivered but define no event id or idempotency key to deduplicate by' });
    webhooks.respondWith(500);
    const invoice = await createPayableInvoice(sheepy, { settings: { notification_url: webhooks.url } });
    await sheepyMock.expireInvoice(account, invoice.id);
    await expect.poll(() => webhooks.deliveries.length, { timeout: 5000 }).toBe(2);
    const [first, second] = webhooks.deliveries;
    expect(Object.keys(first!.json)).toEqual(['type', 'timestamp', 'data']);
    expect(second!.json).toEqual(first!.json);
  });

  test.describe('payouts', () => {
    test.use({ accountSeed: { balances: { tethertrc20: '100' } } });

    test('payout status changes go to the payout notification_url', async ({ sheepy, sheepyMock, account, webhooks }) => {
      const payout = await sheepy.postPayoutsAssertSchema200({
        gate: 'tethertrc20',
        amount: '10',
        address: Addresses.tethertrc20(),
        memo: null,
        settings: { notification_url: webhooks.url },
      });
      for (const status of ['pending', 'confirming', 'done']) await sheepyMock.setPayoutStatus(account, payout.id, status);
      await expect.poll(() => webhooks.ofType('payout_status_changed').length).toBe(3);
      const statuses = webhooks.ofType('payout_status_changed').map((delivery) => (delivery.json.data.payout as { status: string }).status);
      expect(statuses).toEqual(['pending', 'confirming', 'done']);
      expect((webhooks.deliveries.at(-1)!.json.data.payout as { txid: string | null }).txid).not.toBeNull();
    });
  });
});
