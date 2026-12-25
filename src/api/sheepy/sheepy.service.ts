import { z } from 'zod';
import { apiStep } from '../core/api-step.ts';
import { BaseApiService, type ApiRequestParams, type Method, type SendOptions } from '../core/base.api.service.ts';
import { DataMessageErrorSchema } from '../core/error.schemas.ts';
import { SheepyRoutes } from './sheepy.routes.ts';
import {
  Responses,
  type AddressCreateRequest,
  type BalanceChangeRequest,
  type ConvertRequest,
  type InvoiceCreateRequest,
  type MassPayoutCreateRequest,
  type PayoutCreateRequest,
} from './sheepy.schemas.ts';

type Page = { limit?: number; offset?: number };
export type AddressesQuery = Page & {
  id?: string;
  gate?: string;
  customer_id?: string;
  address?: string;
  reference?: string;
  date_from?: string;
  date_to?: string;
};
export type CustomersQuery = Page & { id?: string; email?: string; name?: string; created_from?: string; created_to?: string };
export type TransactionsQuery = Page & { gate?: string; type?: string[]; created_from?: string; created_to?: string };
export type InvoicesQuery = {
  id?: string;
  created_from?: string;
  created_to?: string;
  status?: string[];
  reference?: string;
  description?: string;
  limit?: number;
};
export type PayoutsQuery = {
  id?: string;
  created_from?: string;
  created_to?: string;
  status?: string[];
  gate?: string;
  address?: string;
  memo?: string;
  txid?: string;
  limit?: number;
};
export type MassPayoutsQuery = { status?: string[]; address?: string; memo?: string; created_from?: string; created_to?: string; limit?: number };
export type WithdrawalsQuery = { id?: string; created_from?: string; created_to?: string; status?: string[]; gate?: string; txid?: string; iban?: string; limit?: number };

type Operation = { method: Method; path: string; options?: SendOptions };

export class SheepyService extends BaseApiService {
  async raw({ method, path, options = {} }: Operation, params: ApiRequestParams = {}) {
    return this.send(method, path, options, params);
  }

  async assertError<T extends z.ZodType = typeof DataMessageErrorSchema>(
    operation: Operation,
    status: number,
    schema?: T,
    params: ApiRequestParams = {},
  ): Promise<z.infer<T>> {
    return this.assertSchema(await this.raw(operation, params), status, (schema ?? DataMessageErrorSchema) as T);
  }

  @apiStep('GET /api/v1/gates')
  async getGatesAssertSchema200(params: ApiRequestParams = {}) {
    return (await this.assertSchema(await this.send('GET', SheepyRoutes.gates, {}, params), 200, Responses.gates)).data;
  }

  @apiStep('GET /api/v1/rate')
  async getRateAssertSchema200(query: { from: string; to: string }, params: ApiRequestParams = {}) {
    return (await this.assertSchema(await this.send('GET', SheepyRoutes.rate, { query }, params), 200, Responses.rate)).data;
  }

  @apiStep('GET /api/v1/balance')
  async getBalanceAssertSchema200(params: ApiRequestParams = {}) {
    return (await this.assertSchema(await this.send('GET', SheepyRoutes.balance, {}, params), 200, Responses.balances)).data;
  }

  @apiStep('POST /api/v1/balance/convert/amounts')
  async postConvertAmountsAssertSchema200(body: ConvertRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.balanceConvertAmounts, { body }, params);
    return (await this.assertSchema(response, 200, Responses.conversionAmounts)).data;
  }

  @apiStep('POST /api/v1/balance/convert')
  async postConvertAssertSchema200(body: ConvertRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.balanceConvert, { body }, params);
    return (await this.assertSchema(response, 200, Responses.conversion)).data;
  }

  @apiStep('GET /api/v1/balance/conversion/{id}')
  async getConversionAssertSchema200(conversionId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.balanceConversion(conversionId), {}, params);
    return (await this.assertSchema(response, 200, Responses.conversion)).data;
  }

  @apiStep('POST /api/v1/invoices')
  async postInvoicesAssertSchema200(body: InvoiceCreateRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.invoices, { body }, params);
    return (await this.assertSchema(response, 200, Responses.newInvoice)).data;
  }

  @apiStep('GET /api/v1/invoices')
  async getInvoicesAssertSchema200(query: InvoicesQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.invoices, { query }, params);
    return (await this.assertSchema(response, 200, Responses.invoices)).data;
  }

  @apiStep('GET /api/v1/invoices/{id}')
  async getInvoiceAssertSchema200(invoiceId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.invoice(invoiceId), {}, params);
    return (await this.assertSchema(response, 200, Responses.invoice)).data;
  }

  @apiStep('POST /api/v1/invoices/{id}/currency')
  async postInvoiceCurrencyAssertSchema200(invoiceId: string, gate: string, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.invoiceCurrency(invoiceId), { body: { gate } }, params);
    return (await this.assertSchema(response, 200, Responses.invoice)).data;
  }

  @apiStep('GET /api/v1/invoices/{id}/address')
  async getInvoiceAddressAssertSchema200(invoiceId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.invoiceAddress(invoiceId), {}, params);
    return (await this.assertSchema(response, 200, Responses.invoice)).data;
  }

  @apiStep('POST /api/v1/addresses')
  async postAddressesAssertSchema200(body: AddressCreateRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.addresses, { body }, params);
    return (await this.assertSchema(response, 200, Responses.address)).data;
  }

  @apiStep('GET /api/v1/addresses')
  async getAddressesAssertSchema200(query: AddressesQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.addresses, { query }, params);
    return (await this.assertSchema(response, 200, Responses.addresses)).data;
  }

  @apiStep('GET /api/v1/addresses/{id}')
  async getAddressAssertSchema200(addressId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.address(addressId), {}, params);
    return (await this.assertSchema(response, 200, Responses.address)).data;
  }

  @apiStep('POST /api/v1/customers')
  async postCustomersAssertSchema200(body: { email: string; name?: string | null }, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.customers, { body }, params);
    return (await this.assertSchema(response, 200, Responses.customer)).data;
  }

  @apiStep('GET /api/v1/customers')
  async getCustomersAssertSchema200(query: CustomersQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.customers, { query }, params);
    return (await this.assertSchema(response, 200, Responses.customers)).data;
  }

  @apiStep('GET /api/v1/customers/{id}')
  async getCustomerAssertSchema200(customerId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.customer(customerId), {}, params);
    return (await this.assertSchema(response, 200, Responses.customer)).data;
  }

  @apiStep('GET /api/v1/customers/{id}/transactions')
  async getCustomerTransactionsAssertSchema200(customerId: string, query: TransactionsQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.customerTransactions(customerId), { query }, params);
    return (await this.assertSchema(response, 200, Responses.transactions)).data;
  }

  @apiStep('POST /api/v1/customers/{id}/credit')
  async postCustomerCreditAssertSchema200(customerId: string, body: BalanceChangeRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.customerCredit(customerId), { body }, params);
    return this.assertSchema(response, 200, Responses.balanceChange);
  }

  @apiStep('POST /api/v1/customers/{id}/debit')
  async postCustomerDebitAssertSchema200(customerId: string, body: BalanceChangeRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.customerDebit(customerId), { body }, params);
    return this.assertSchema(response, 200, Responses.balanceChange);
  }

  @apiStep('POST /api/v1/payouts')
  async postPayoutsAssertSchema200(body: PayoutCreateRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.payouts, { body }, params);
    return (await this.assertSchema(response, 200, Responses.payout)).data;
  }

  @apiStep('GET /api/v1/payouts')
  async getPayoutsAssertSchema200(query: PayoutsQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.payouts, { query }, params);
    return (await this.assertSchema(response, 200, Responses.payouts)).data;
  }

  @apiStep('GET /api/v1/payouts/{id}')
  async getPayoutAssertSchema200(payoutId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.payout(payoutId), {}, params);
    return (await this.assertSchema(response, 200, Responses.payout)).data;
  }

  @apiStep('POST /api/v1/payouts/validate-address')
  async postValidateAddressAssertSchema200(body: { gate: string; address: string; memo?: string | null }, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.payoutValidateAddress, { body }, params);
    return (await this.assertSchema(response, 200, Responses.validateAddress)).data;
  }

  @apiStep('POST /api/v1/mass-payouts')
  async postMassPayoutsAssertSchema200(body: MassPayoutCreateRequest, params: ApiRequestParams = {}) {
    const response = await this.send('POST', SheepyRoutes.massPayouts, { body }, params);
    return (await this.assertSchema(response, 200, Responses.massPayout)).data;
  }

  @apiStep('GET /api/v1/mass-payouts')
  async getMassPayoutsAssertSchema200(query: MassPayoutsQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.massPayouts, { query }, params);
    return (await this.assertSchema(response, 200, Responses.massPayouts)).data;
  }

  @apiStep('GET /api/v1/mass-payouts/{id}')
  async getMassPayoutAssertSchema200(massPayoutId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.massPayout(massPayoutId), {}, params);
    return (await this.assertSchema(response, 200, Responses.massPayout)).data;
  }

  @apiStep('GET /api/v1/withdrawals')
  async getWithdrawalsAssertSchema200(query: WithdrawalsQuery = {}, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.withdrawals, { query }, params);
    return (await this.assertSchema(response, 200, Responses.withdrawals)).data;
  }

  @apiStep('GET /api/v1/withdrawals/{id}')
  async getWithdrawalAssertSchema200(withdrawalId: string, params: ApiRequestParams = {}) {
    const response = await this.send('GET', SheepyRoutes.withdrawal(withdrawalId), {}, params);
    return (await this.assertSchema(response, 200, Responses.withdrawal)).data;
  }
}

export const Operations = {
  gates: (): Operation => ({ method: 'GET', path: SheepyRoutes.gates }),
  rate: (query: Record<string, string>): Operation => ({ method: 'GET', path: SheepyRoutes.rate, options: { query } }),
  balance: (): Operation => ({ method: 'GET', path: SheepyRoutes.balance }),
  convertAmounts: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.balanceConvertAmounts, options: { body } }),
  convert: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.balanceConvert, options: { body } }),
  conversion: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.balanceConversion(id) }),
  createInvoice: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.invoices, options: { body } }),
  invoices: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.invoices, options: { query } }),
  invoice: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.invoice(id) }),
  invoiceCurrency: (id: string, body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.invoiceCurrency(id), options: { body } }),
  invoiceAddress: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.invoiceAddress(id) }),
  createAddress: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.addresses, options: { body } }),
  addresses: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.addresses, options: { query } }),
  address: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.address(id) }),
  createCustomer: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.customers, options: { body } }),
  customers: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.customers, options: { query } }),
  customer: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.customer(id) }),
  customerTransactions: (id: string, query: SendOptions['query'] = {}): Operation => ({
    method: 'GET',
    path: SheepyRoutes.customerTransactions(id),
    options: { query },
  }),
  customerCredit: (id: string, body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.customerCredit(id), options: { body } }),
  customerDebit: (id: string, body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.customerDebit(id), options: { body } }),
  createPayout: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.payouts, options: { body } }),
  payouts: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.payouts, options: { query } }),
  payout: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.payout(id) }),
  validateAddress: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.payoutValidateAddress, options: { body } }),
  createMassPayout: (body: unknown): Operation => ({ method: 'POST', path: SheepyRoutes.massPayouts, options: { body } }),
  massPayouts: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.massPayouts, options: { query } }),
  massPayout: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.massPayout(id) }),
  withdrawals: (query: SendOptions['query'] = {}): Operation => ({ method: 'GET', path: SheepyRoutes.withdrawals, options: { query } }),
  withdrawal: (id: string): Operation => ({ method: 'GET', path: SheepyRoutes.withdrawal(id) }),
} as const;
