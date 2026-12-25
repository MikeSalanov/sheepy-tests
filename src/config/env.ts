import { z } from 'zod';

const EnvSchema = z.object({
  SHEEPY_TARGET: z.enum(['mock', 'sandbox']).default('mock'),
  SHEEPY_MOCK_PORT: z.coerce.number().int().positive().default(4020),
  SHEEPY_API_KEY: z.string().optional().default(''),
  SHEEPY_SECRET_KEY: z.string().optional().default(''),
  ALLOW_SANDBOX_MUTATIONS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});

const parsed = EnvSchema.parse(process.env);

export const LIVE_API_BASE_URL = 'https://api.sheepy.com';

const mockBaseUrl = `http://127.0.0.1:${parsed.SHEEPY_MOCK_PORT}`;

export const env = {
  target: parsed.SHEEPY_TARGET,
  isMock: parsed.SHEEPY_TARGET === 'mock',
  baseUrl: parsed.SHEEPY_TARGET === 'mock' ? mockBaseUrl : LIVE_API_BASE_URL,
  mockBaseUrl,
  mockPort: parsed.SHEEPY_MOCK_PORT,
  sandboxCredentials:
    parsed.SHEEPY_API_KEY && parsed.SHEEPY_SECRET_KEY
      ? { apiKey: parsed.SHEEPY_API_KEY, secretKey: parsed.SHEEPY_SECRET_KEY }
      : null,
  allowSandboxMutations: parsed.ALLOW_SANDBOX_MUTATIONS,
} as const;
