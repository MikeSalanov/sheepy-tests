import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { env } from '../config/env.ts';
import type { Credentials } from '../api/core/base.api.service.ts';
import { SheepyService } from '../api/sheepy/sheepy.service.ts';
import { WebhookReceiver } from '../helpers/webhook-receiver.ts';
import { Tags } from '../constants/tags.ts';

export type AccountSeed = {
  permissions?: string[];
  allowedIps?: string[];
  sandbox?: boolean;
  balances?: Record<string, string>;
  notificationUrl?: string;
  allowInsecureWebhooks?: boolean;
  rateLimit?: number;
  preConversionGates?: string[];
  profile?: Record<string, unknown>;
  withdrawals?: Array<Record<string, unknown>>;
};

export type MockAccount = Credentials & { notificationSecret: string };

export class SheepyMockControl {
  private readonly request: APIRequestContext;

  constructor(request: APIRequestContext) {
    this.request = request;
  }

  private async post<T = unknown>(path: string, data: Record<string, unknown>): Promise<T> {
    const response = await this.request.post(`${env.mockBaseUrl}${path}`, { data, failOnStatusCode: false });
    expect(response.status(), `${path}: ${await response.text()}`).toBe(200);
    return (await response.json()) as T;
  }

  async createAccount(seed: AccountSeed = {}) {
    return this.post<MockAccount>('/__mock/accounts', seed);
  }

  async payInvoice(account: Credentials, invoiceId: string, amount: string, options: { confirmed?: boolean; txid?: string } = {}) {
    return this.post(`/__mock/invoices/${invoiceId}/payments`, { apiKey: account.apiKey, amount, ...options });
  }

  async confirmInvoice(account: Credentials, invoiceId: string) {
    return this.post(`/__mock/invoices/${invoiceId}/confirm`, { apiKey: account.apiKey });
  }

  async expireInvoice(account: Credentials, invoiceId: string) {
    return this.post(`/__mock/invoices/${invoiceId}/expire`, { apiKey: account.apiKey });
  }

  async deposit(account: Credentials, addressId: string, amount: string, txid?: string) {
    return this.post(`/__mock/addresses/${addressId}/deposits`, { apiKey: account.apiKey, amount, txid });
  }

  async setPayoutStatus(account: Credentials, payoutId: string, status: string, txid?: string) {
    return this.post(`/__mock/payouts/${payoutId}/status`, { apiKey: account.apiKey, status, txid });
  }

  async webhookLog(account: Credentials) {
    const response = await this.request.get(`${env.mockBaseUrl}/__mock/webhooks?apiKey=${account.apiKey}`);
    return ((await response.json()) as { data: Array<{ type: string; attempt: number; status: number | null }> }).data;
  }

  async holds(account: Credentials) {
    const response = await this.request.get(`${env.mockBaseUrl}/__mock/holds?apiKey=${account.apiKey}`);
    const { data } = (await response.json()) as { data: Array<{ gate: string; hold: string }> };
    return Object.fromEntries(data.map((item) => [item.gate, item.hold]));
  }
}

type ApiFixtures = {
  sheepyMock: SheepyMockControl;
  accountSeed: AccountSeed;
  account: MockAccount;
  sheepy: SheepyService;
  anonymousSheepy: SheepyService;
  serviceFor: (account: Credentials | null) => SheepyService;
  webhooks: WebhookReceiver;
  sandboxGuard: void;
};

export const test = base.extend<ApiFixtures>({
  sheepyMock: async ({ request }, use) => {
    test.skip(!env.isMock, 'mock control is available only against the local mock');
    await use(new SheepyMockControl(request));
  },
  accountSeed: [{}, { option: true }],
  sandboxGuard: [
    async ({ accountSeed }, use, testInfo) => {
      if (!env.isMock) {
        test.skip(Object.keys(accountSeed).length > 0, 'needs a seeded mock account');
        test.skip(
          !testInfo.tags.includes(Tags.SANDBOX_SAFE) && !env.allowSandboxMutations,
          'creates data in the sandbox: set ALLOW_SANDBOX_MUTATIONS=true to run it',
        );
      }
      await use();
    },
    { auto: true },
  ],
  webhooks: async ({}, use) => {
    const receiver = await new WebhookReceiver().start();
    await use(receiver);
    await receiver.stop();
  },
  account: async ({ request, accountSeed }, use) => {
    if (!env.isMock) {
      test.skip(!env.sandboxCredentials, 'set SHEEPY_API_KEY and SHEEPY_SECRET_KEY to run against the sandbox');
      await use({ ...env.sandboxCredentials!, notificationSecret: '' });
      return;
    }
    await use(await new SheepyMockControl(request).createAccount(accountSeed));
  },
  serviceFor: async ({ request }, use) => {
    await use((credentials) => new SheepyService(request, env.baseUrl, credentials));
  },
  sheepy: async ({ serviceFor, account }, use) => {
    await use(serviceFor(account));
  },
  anonymousSheepy: async ({ serviceFor }, use) => {
    await use(serviceFor(null));
  },
});

export { expect };
