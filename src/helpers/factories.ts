import { randomBytes } from 'node:crypto';
import type { InvoiceCreateRequest } from '../api/sheepy/sheepy.schemas.ts';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

const pick = (alphabet: string, length: number) =>
  [...randomBytes(length)].map((byte) => alphabet[byte % alphabet.length]).join('');

export const uniqueRef = (prefix = 'qa') => `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

export const Addresses = {
  bitcoin: () => `tb1q${pick(BECH32, 38)}`,
  ethereum: () => `0x${randomBytes(20).toString('hex')}`,
  tethererc20: () => `0x${randomBytes(20).toString('hex')}`,
  tethertrc20: () => `T${pick(BASE58, 33)}`,
  ripple: () => `r${pick(BASE58, 33)}`,
} as const;

export const invoiceRequest = (overrides: Partial<InvoiceCreateRequest> = {}): InvoiceCreateRequest => ({
  amount: '100.00',
  reference: uniqueRef('order'),
  description: 'QA test order',
  email: 'buyer@example.com',
  back_url: 'https://shop.example.com/cart',
  success_url: 'https://shop.example.com/thanks',
  ...overrides,
});
