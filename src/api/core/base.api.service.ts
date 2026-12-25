import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { z } from 'zod';
import { signRequest, unixSeconds } from '../../helpers/signature.ts';

export type Credentials = { apiKey: string; secretKey: string };

export type ApiRequestParams = {
  credentials?: Credentials | null;
  headers?: Record<string, string>;
  rawBody?: string;
  timestamp?: number;
  requestTtl?: number;
  signatureOverride?: string;
};

export type QueryValue = string | number | boolean | Array<string | number>;

export type SendOptions = {
  query?: Record<string, QueryValue | undefined>;
  body?: unknown;
};

export type Method = 'GET' | 'POST';

export class BaseApiService {
  protected readonly request: APIRequestContext;
  protected readonly baseUrl: string;
  protected readonly credentials: Credentials | null;

  constructor(request: APIRequestContext, baseUrl: string, credentials: Credentials | null) {
    this.request = request;
    this.baseUrl = baseUrl;
    this.credentials = credentials;
  }

  protected buildUrl(path: string, query: SendOptions['query'] = {}): string {
    const url = new URL(path, this.baseUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) for (const item of value) url.searchParams.append(`${key}[]`, String(item));
      else url.searchParams.append(key, String(value));
    }
    return url.toString();
  }

  protected async send(method: Method, path: string, options: SendOptions = {}, params: ApiRequestParams = {}) {
    const credentials = params.credentials === undefined ? this.credentials : params.credentials;
    const query = params.requestTtl === undefined ? options.query : { ...options.query, requestTtl: params.requestTtl };
    const url = this.buildUrl(path, query);
    const body = params.rawBody ?? (options.body === undefined ? '' : JSON.stringify(options.body));
    const signed = credentials
      ? signRequest(credentials, { method, url, body }, params.timestamp ?? unixSeconds())
      : undefined;
    return this.request.fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...signed,
        ...(signed && params.signatureOverride ? { 'x-signature': params.signatureOverride } : {}),
        ...params.headers,
      },
      ...(body ? { data: body } : {}),
      failOnStatusCode: false,
    });
  }

  protected async assertSchema<T extends z.ZodType>(
    response: APIResponse,
    expectedStatus: number,
    schema: T,
  ): Promise<z.infer<T>> {
    const text = await response.text();
    expect(response.status(), `${response.url()} responded ${response.status()}: ${text.slice(0, 500)}`).toBe(
      expectedStatus,
    );
    const result = schema.safeParse(text.length ? JSON.parse(text) : undefined);
    if (!result.success) {
      throw new Error(
        `Response of ${response.url()} does not match schema:\n${z.prettifyError(result.error)}\nBody: ${text.slice(0, 1000)}`,
      );
    }
    return result.data;
  }
}
