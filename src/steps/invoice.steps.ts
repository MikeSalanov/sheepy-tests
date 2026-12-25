import { test } from '@playwright/test';
import type { MockAccount, SheepyMockControl } from '../fixtures/api.fixtures.ts';
import type { SheepyService } from '../api/sheepy/sheepy.service.ts';
import type { InvoiceCreateRequest } from '../api/sheepy/sheepy.schemas.ts';
import { invoiceRequest } from '../helpers/factories.ts';

export const createPayableInvoice = async (
  sheepy: SheepyService,
  overrides: Partial<InvoiceCreateRequest> = {},
  gate = 'tethertrc20',
) =>
  test.step(`create invoice payable in ${gate}`, async () => {
    const invoice = await sheepy.postInvoicesAssertSchema200(invoiceRequest({ gate, ...overrides }));
    return sheepy.getInvoiceAddressAssertSchema200(invoice.id);
  });

export const payInFull = async (mock: SheepyMockControl, account: MockAccount, invoice: { id: string; amounts: { requested: { payment: { value: string | null } } } }, confirmed = true) =>
  test.step('customer pays the requested amount', async () => {
    await mock.payInvoice(account, invoice.id, invoice.amounts.requested.payment.value!, { confirmed });
  });
