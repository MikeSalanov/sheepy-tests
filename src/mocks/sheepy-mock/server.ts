import http from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, toExpNeg: -40, toExpPos: 40 });

const PORT = Number(process.env.SHEEPY_MOCK_PORT ?? 4020);
const WEBHOOK_RETRY_DELAYS_MS = (process.env.SHEEPY_MOCK_WEBHOOK_RETRY_MS ?? '150,300,600').split(',').map(Number);
const INVOICE_TTL_MS = 15 * 60 * 1000;
const SERVICE_FEE_PERCENT = 1;
const CONVERSION_FEE_PERCENT = 0.5;
const MERCHANT_CURRENCY = 'EUR';
const DEFAULT_REQUEST_TTL = 30;
const MASS_PAYOUT_MAX_ROWS = 1000;

const MESSAGES = {
  jsonOnly: 'Only JSON requests are allowed.',
  timestamp: 'The request timestamp is invalid or expired. Please double-check and try again.',
  token: 'The provided API token is invalid. Please double-check and try again.',
  signature: 'The request signature is invalid. Please double-check and try again.',
  forbidden: 'This action is unauthorized.',
  ipNotAllowed: 'Requests from this IP address are not allowed for this token.',
  notFound: 'Not found.',
  badRequest: 'Bad Request.',
  tooManyRequests: 'Too Many Attempts.',
} as const;

const PERMISSIONS = [
  'payout:get',
  'payout:create',
  'mass_payout:get',
  'mass_payout:create',
  'balance:convert',
  'recurring_payments',
  'withdrawal:get',
] as const;

const IP_RESTRICTED = new Set(['payout:create', 'mass_payout:create', 'balance:convert', 'recurring_payments']);

type GateDef = {
  name: string;
  ticker: string;
  title: string;
  network: string;
  decimals: number;
  depositFee: string;
  withdrawalFee: string;
  min: string;
  max: string;
  memo: string | null;
  fiat: boolean;
  depositEnabled: boolean;
  withdrawalEnabled: boolean;
  addressRe: RegExp;
  memoRe: RegExp | null;
  explorer: string;
};

const GATES: GateDef[] = [
  {
    name: 'bitcoin',
    ticker: 'BTC',
    title: 'Bitcoin',
    network: 'BTC',
    decimals: 8,
    depositFee: '0',
    withdrawalFee: '0.00005',
    min: '0.0001',
    max: '5',
    memo: null,
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: true,
    addressRe: /^(?:bc1|tb1)[02-9ac-hj-np-z]{25,62}$|^[13mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/,
    memoRe: null,
    explorer: 'https://mempool.space/testnet',
  },
  {
    name: 'ethereum',
    ticker: 'ETH',
    title: 'Ethereum',
    network: 'ETH',
    decimals: 8,
    depositFee: '0',
    withdrawalFee: '0.0005',
    min: '0.005',
    max: '100',
    memo: null,
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: true,
    addressRe: /^0x[0-9a-fA-F]{40}$/,
    memoRe: null,
    explorer: 'https://sepolia.etherscan.io',
  },
  {
    name: 'tethererc20',
    ticker: 'USDT',
    title: 'Tether ERC20',
    network: 'ETH',
    decimals: 6,
    depositFee: '0',
    withdrawalFee: '1',
    min: '5',
    max: '50000',
    memo: null,
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: true,
    addressRe: /^0x[0-9a-fA-F]{40}$/,
    memoRe: null,
    explorer: 'https://sepolia.etherscan.io',
  },
  {
    name: 'tethertrc20',
    ticker: 'USDT',
    title: 'Tether TRC20',
    network: 'TRX',
    decimals: 6,
    depositFee: '0',
    withdrawalFee: '1',
    min: '5',
    max: '50000',
    memo: null,
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: true,
    addressRe: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
    memoRe: null,
    explorer: 'https://nile.tronscan.org/#',
  },
  {
    name: 'ripple',
    ticker: 'XRP',
    title: 'Ripple',
    network: 'XRP',
    decimals: 6,
    depositFee: '0',
    withdrawalFee: '0.1',
    min: '10',
    max: '100000',
    memo: 'required',
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: true,
    addressRe: /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/,
    memoRe: /^\d{1,10}$/,
    explorer: 'https://testnet.xrpl.org',
  },
  {
    name: 'litecoin',
    ticker: 'LTC',
    title: 'Litecoin',
    network: 'LTC',
    decimals: 8,
    depositFee: '0',
    withdrawalFee: '0.001',
    min: '0.01',
    max: '1000',
    memo: null,
    fiat: false,
    depositEnabled: true,
    withdrawalEnabled: false,
    addressRe: /^(?:ltc1|tltc1)[02-9ac-hj-np-z]{25,62}$|^[LM3Qm][a-km-zA-HJ-NP-Z1-9]{25,34}$/,
    memoRe: null,
    explorer: 'https://litecoinspace.org/testnet',
  },
  {
    name: 'eur',
    ticker: 'EUR',
    title: 'Euro',
    network: 'SEPA',
    decimals: 2,
    depositFee: '0',
    withdrawalFee: '1',
    min: '10',
    max: '100000',
    memo: null,
    fiat: true,
    depositEnabled: true,
    withdrawalEnabled: false,
    addressRe: /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/,
    memoRe: null,
    explorer: '',
  },
];

const gateByName = new Map(GATES.map((gate) => [gate.name, gate]));
const cryptoGates = () => GATES.filter((gate) => !gate.fiat);

const EUR_PRICES: Record<string, string> = {
  BTC: '70000',
  ETH: '2050',
  USDT: '0.86',
  XRP: '0.5',
  LTC: '70',
  EUR: '1',
  USD: '0.86',
};

const FIAT_DECIMALS = 2;

const priceOf = (ticker: string) => {
  const price = EUR_PRICES[ticker.toUpperCase()];
  return price === undefined ? null : new Decimal(price);
};

const rateBetween = (from: string, to: string) => {
  const a = priceOf(from);
  const b = priceOf(to);
  return a && b ? a.div(b) : null;
};

const decimalsOfTicker = (ticker: string) => {
  const gate = GATES.find((item) => item.ticker === ticker);
  return gate ? gate.decimals : FIAT_DECIMALS;
};

const fmt = (value: Decimal, decimals: number, rounding: Decimal.Rounding = Decimal.ROUND_DOWN) =>
  value.toDecimalPlaces(decimals, rounding).toFixed(decimals);

const trim = (value: Decimal, decimals = 12) => value.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toString();

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
let lastUlidTime = 0;
let ulidCounter = 0;

const ulid = () => {
  let now = Date.now();
  if (now <= lastUlidTime) {
    ulidCounter += 1;
    now = lastUlidTime;
  } else {
    lastUlidTime = now;
    ulidCounter = 0;
  }
  let time = '';
  let t = now;
  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const random = randomBytes(16);
  let rest = '';
  for (let i = 0; i < 16; i += 1) rest += CROCKFORD[(random[i]! + (i === 15 ? ulidCounter : 0)) % 32];
  return time + rest;
};

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

const randomFrom = (alphabet: string, length: number) => {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += alphabet[bytes[i]! % alphabet.length];
  return out;
};

const generateAddress = (gate: GateDef): { address: string; memo: string | null } => {
  switch (gate.name) {
    case 'bitcoin':
      return { address: `tb1q${randomFrom(BECH32, 38)}`, memo: null };
    case 'litecoin':
      return { address: `tltc1q${randomFrom(BECH32, 38)}`, memo: null };
    case 'ethereum':
    case 'tethererc20':
      return { address: `0x${randomBytes(20).toString('hex')}`, memo: null };
    case 'tethertrc20':
      return { address: `T${randomFrom(BASE58, 33)}`, memo: null };
    case 'ripple':
      return { address: `r${randomFrom(BASE58, 33)}`, memo: String(100000 + (randomBytes(3).readUIntBE(0, 3) % 900000)) };
    default:
      return { address: `LT${randomFrom('0123456789', 18)}`, memo: null };
  }
};

const randomTxid = (gate: GateDef) =>
  gate.network === 'ETH' ? `0x${randomBytes(32).toString('hex')}` : randomBytes(32).toString('hex');

type Profile = {
  currency: string;
  serviceFeeType: 'on_top' | 'included';
  conversionFeeType: 'on_top' | 'included';
  networkFeeType: 'on_top' | 'included';
  autocomplete: boolean;
  autocompleteOverpaid: boolean;
  underpaid: number;
  gates: string[];
};

type InvoiceSettings = {
  serviceFeeType: 'on_top' | 'included';
  conversionFeeType: 'on_top' | 'included';
  networkFeeType: 'on_top' | 'included';
  autocomplete: boolean;
  autocompleteOverpaid: boolean;
  underpaid: number;
  underpaidFixed: number | null;
  gates: string[];
  notificationUrl: string | null;
};

type InvoiceRec = {
  id: string;
  status: string;
  reference: string | null;
  description: string | null;
  email: string | null;
  backUrl: string | null;
  successUrl: string | null;
  createdAt: Date;
  expiresAt: Date;
  completedAt: Date | null;
  createdBy: string;
  currency: string;
  amount: Decimal;
  gate: string | null;
  addressId: string | null;
  address: string | null;
  memo: string | null;
  txids: string[];
  paid: Decimal;
  credited: boolean;
  customerId: string | null;
  settings: InvoiceSettings;
};

type AddressRec = {
  id: string;
  type: 'merchant_deposit' | 'customer_deposit';
  reference: string | null;
  gate: string;
  address: string;
  memo: string | null;
  customerId: string | null;
  createdAt: Date;
};

type PayoutRec = {
  id: string;
  status: string;
  gate: string;
  amount: Decimal;
  address: string;
  memo: string | null;
  selfTransfer: boolean;
  description: string | null;
  createdAt: Date;
  txid: string | null;
  networkFee: Decimal;
  customerId: string | null;
  notificationUrl: string | null;
  conversionId: string | null;
  massPayoutId: string | null;
};

type MassPayoutRec = {
  id: string;
  status: string;
  errors: Array<{ index: number; column: string; value: string | null; error: boolean; row: Record<string, unknown> }>;
  data: Array<{ gate: string; amount: string; address: string; memo: string | null }>;
  payoutIds: string[];
  createdAt: Date;
};

type ConversionRec = {
  id: string;
  createdAt: Date;
  gateFrom: string;
  gateTo: string;
  amountFrom: Decimal;
  amountTo: Decimal;
  fee: Decimal;
  rate: Decimal;
  description: string | null;
  reference: { type: string; id: string } | null;
};

type TransactionRec = {
  id: string;
  gate: string;
  type: string;
  amount: Decimal;
  referenceType: string | null;
  referenceId: string | null;
  createdAt: Date;
};

type CustomerRec = {
  id: string;
  email: string;
  name: string | null;
  createdAt: Date;
  balances: Map<string, Decimal>;
  transactions: TransactionRec[];
};

type WithdrawalRec = {
  id: string;
  status: string;
  createdAt: Date;
  amount: Decimal;
  networkFee: Decimal;
  serviceFee: Decimal;
  gate: string;
  iban: string;
  bic: string | null;
  accountName: string | null;
  txid: string | null;
};

type WebhookAttempt = {
  type: string;
  url: string;
  attempt: number;
  status: number | null;
  error: string | null;
  at: string;
  body: string;
};

type Account = {
  apiKey: string;
  secretKey: string;
  notificationSecret: string;
  permissions: Set<string>;
  allowedIps: string[];
  sandbox: boolean;
  notificationUrl: string | null;
  allowInsecureWebhooks: boolean;
  rateLimit: number;
  windowStart: number;
  windowCount: number;
  preConversionGates: string[];
  profile: Profile;
  balances: Map<string, Decimal>;
  holds: Map<string, Decimal>;
  invoices: Map<string, InvoiceRec>;
  addresses: Map<string, AddressRec>;
  payouts: Map<string, PayoutRec>;
  massPayouts: Map<string, MassPayoutRec>;
  conversions: Map<string, ConversionRec>;
  customers: Map<string, CustomerRec>;
  withdrawals: Map<string, WithdrawalRec>;
  webhooks: WebhookAttempt[];
};

const accounts = new Map<string, Account>();

type Reply = { status: number; body: unknown; headers?: Record<string, string> };

const ok = (body: unknown): Reply => ({ status: 200, body });
const dataError = (status: number, message: string): Reply => ({ status, body: { data: { message } } });
const messageError = (status: number, message: string): Reply => ({ status, body: { message } });

class Validation {
  errors: Record<string, string[]> = {};

  add(field: string, message: string) {
    (this.errors[field] ??= []).push(message);
  }

  get failed() {
    return Object.keys(this.errors).length > 0;
  }

  reply(): Reply {
    const messages = Object.values(this.errors).flat();
    const extra = messages.length > 1 ? ` (and ${messages.length - 1} more error${messages.length > 2 ? 's' : ''})` : '';
    return { status: 422, body: { message: `${messages[0]}${extra}`, errors: this.errors } };
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const DECIMAL_RE = /^\d+(\.\d+)?$/;

const parseAmount = (value: unknown): Decimal | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return new Decimal(value);
  if (typeof value === 'string' && DECIMAL_RE.test(value)) return new Decimal(value);
  return null;
};

const optionalString = (v: Validation, body: Record<string, unknown>, field: string, max = 255) => {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    v.add(field, `The ${field} field must be a string.`);
    return null;
  }
  if (value.length > max) v.add(field, `The ${field} field must not be greater than ${max} characters.`);
  return value;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const iso = (date: Date) => date.toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');

const balanceOf = (map: Map<string, Decimal>, gate: string) => map.get(gate) ?? new Decimal(0);
const addTo = (map: Map<string, Decimal>, gate: string, delta: Decimal) => map.set(gate, balanceOf(map, gate).plus(delta));

const moneyOf = (value: Decimal, currency: string, rounding: Decimal.Rounding = Decimal.ROUND_DOWN) => ({
  currency,
  value: fmt(value, decimalsOfTicker(currency), rounding),
});

const convert = (value: Decimal, from: string, to: string) => {
  const rate = rateBetween(from, to);
  if (!rate) throw new Error(`no rate ${from}->${to}`);
  return value.mul(rate);
};

const invoiceFigures = (invoice: InvoiceRec) => {
  const fee = invoice.amount.mul(SERVICE_FEE_PERCENT).div(100);
  const onTop = invoice.settings.serviceFeeType === 'on_top';
  const requested = onTop ? invoice.amount.plus(fee) : invoice.amount;
  const final = onTop ? invoice.amount : invoice.amount.minus(fee);
  const ticker = invoice.gate ? gateByName.get(invoice.gate)!.ticker : null;
  const requestedPayment = ticker ? convert(requested, invoice.currency, ticker) : null;
  const decimals = ticker ? decimalsOfTicker(ticker) : FIAT_DECIMALS;
  const requestedPaymentRounded = requestedPayment ? requestedPayment.toDecimalPlaces(decimals, Decimal.ROUND_UP) : null;
  return { fee, requested, final, ticker, requestedPayment: requestedPaymentRounded };
};

const triple = (invoice: InvoiceRec, originalValue: Decimal, ticker: string | null, rounding: Decimal.Rounding) => ({
  original: moneyOf(originalValue, invoice.currency, rounding),
  payment: ticker
    ? moneyOf(convert(originalValue, invoice.currency, ticker), ticker, rounding)
    : { currency: null, value: null },
  base: moneyOf(convert(originalValue, invoice.currency, MERCHANT_CURRENCY), MERCHANT_CURRENCY, rounding),
});

const renderInvoice = (invoice: InvoiceRec) => {
  const figures = invoiceFigures(invoice);
  const ticker = figures.ticker;
  const gate = invoice.gate ? gateByName.get(invoice.gate)! : null;
  const paidOriginal = ticker ? convert(invoice.paid, ticker, invoice.currency) : new Decimal(0);
  const settings = invoice.settings;
  return {
    id: invoice.id,
    status: invoice.status,
    url: `https://www.sheepy.com/invoice/${invoice.id}`,
    reference: invoice.reference,
    description: invoice.description,
    back_url: invoice.backUrl,
    success_url: invoice.successUrl,
    email: invoice.email,
    created_at: iso(invoice.createdAt),
    expires_at: iso(invoice.expiresAt),
    completed_at: invoice.completedAt ? iso(invoice.completedAt) : null,
    expires_in: invoice.expiresAt.getTime() - Date.now(),
    created_by: invoice.createdBy,
    amounts: {
      invoice: triple(invoice, invoice.amount, ticker, Decimal.ROUND_HALF_UP),
      requested: triple(invoice, figures.requested, ticker, Decimal.ROUND_UP),
      paid: {
        original: moneyOf(paidOriginal, invoice.currency),
        payment: ticker ? moneyOf(invoice.paid, ticker) : { currency: null, value: null },
        base: moneyOf(convert(paidOriginal, invoice.currency, MERCHANT_CURRENCY), MERCHANT_CURRENCY),
      },
      price: triple(invoice, invoice.amount, ticker, Decimal.ROUND_HALF_UP),
      taxes: triple(invoice, new Decimal(0), ticker, Decimal.ROUND_HALF_UP),
      final: triple(invoice, figures.final, ticker, Decimal.ROUND_DOWN),
    },
    invoice_currency: invoice.currency,
    payment: {
      gate: invoice.gate,
      address: invoice.address,
      address_id: invoice.addressId,
      memo: invoice.memo,
      txid: [...invoice.txids],
      currency: ticker,
      network: gate ? gate.network : null,
    },
    fees: {
      network: '0',
      service: trim(figures.fee, decimalsOfTicker(invoice.currency)),
      total: trim(figures.fee, decimalsOfTicker(invoice.currency)),
    },
    rate: ticker ? trim(rateBetween(ticker, invoice.currency)!) : null,
    customer_id: invoice.customerId,
    settings: {
      service_fee_type: settings.serviceFeeType,
      service_fee_percent: SERVICE_FEE_PERCENT,
      conversion_fee_type: settings.conversionFeeType,
      conversion_fee_percent: CONVERSION_FEE_PERCENT,
      network_fee_type: settings.networkFeeType,
      taxes_type: 'exempt',
      taxes_rate: 0,
      conversion: null,
      autocomplete: settings.autocomplete,
      autocomplete_overpaid: settings.autocompleteOverpaid,
      underpaid: settings.underpaidFixed === null ? settings.underpaid : 0,
      underpaid_fixed: settings.underpaidFixed,
      gates: [...settings.gates],
      underpaid_disregard: null,
    },
  };
};

const renderAddress = (address: AddressRec) => {
  const gate = gateByName.get(address.gate)!;
  return {
    id: address.id,
    type: address.type,
    reference: address.reference,
    gate: address.gate,
    gates: GATES.filter((item) => item.addressRe.source === gate.addressRe.source).map((item) => item.name),
    address: address.address,
    memo: address.memo,
    customer_id: address.customerId,
    created_at: iso(address.createdAt),
    options: gate.fiat ? { bic: 'SHPYLT21XXX', company_name: 'Sheepy Sandbox UAB' } : null,
  };
};

const renderPayout = (payout: PayoutRec) => {
  const gate = gateByName.get(payout.gate)!;
  return {
    id: payout.id,
    status: payout.status,
    currency: gate.ticker,
    gate: payout.gate,
    amount: fmt(payout.amount, gate.decimals),
    address: payout.address,
    memo: payout.memo,
    self_transfer: payout.selfTransfer,
    description: payout.description,
    created_at: iso(payout.createdAt),
    txid: payout.txid,
    network_fee: fmt(payout.networkFee, gate.decimals),
    customer_id: payout.customerId,
    settings: payout.notificationUrl ? { notification_url: payout.notificationUrl } : null,
    conversion_id: payout.conversionId,
  };
};

const renderMassPayout = (account: Account, mass: MassPayoutRec) => ({
  id: mass.id,
  status: mass.status,
  errors: mass.errors,
  data: mass.data,
  payouts: mass.payoutIds.map((id) => {
    const payout = account.payouts.get(id)!;
    const gate = gateByName.get(payout.gate)!;
    return {
      id: payout.id,
      status: payout.status,
      amount: fmt(payout.amount, gate.decimals),
      address: payout.address,
      memo: payout.memo,
      created_at: iso(payout.createdAt),
    };
  }),
  created_at: iso(mass.createdAt),
});

const originalBase = (value: Decimal, ticker: string) => ({
  original: moneyOf(value, ticker),
  base: moneyOf(convert(value, ticker, MERCHANT_CURRENCY), MERCHANT_CURRENCY),
});

const renderConversion = (conversion: ConversionRec) => {
  const from = gateByName.get(conversion.gateFrom)!;
  const to = gateByName.get(conversion.gateTo)!;
  return {
    id: conversion.id,
    created_at: iso(conversion.createdAt),
    from: { gate: from.name, amount: originalBase(conversion.amountFrom, from.ticker) },
    to: {
      gate: to.name,
      amount: originalBase(conversion.amountTo, to.ticker),
      net_amount: originalBase(conversion.amountTo.minus(conversion.fee), to.ticker),
    },
    fee: { gate: to.name, amount: originalBase(conversion.fee, to.ticker) },
    description: conversion.description,
    rate: trim(conversion.rate),
    reference: conversion.reference,
  };
};

const customerTotal = (customer: CustomerRec) => {
  let total = new Decimal(0);
  for (const [gate, value] of customer.balances) total = total.plus(convert(value, gateByName.get(gate)!.ticker, MERCHANT_CURRENCY));
  return total;
};

const renderCustomer = (customer: CustomerRec, full: boolean) => ({
  id: customer.id,
  email: customer.email,
  name: customer.name,
  created_at: iso(customer.createdAt),
  total_balance: moneyOf(customerTotal(customer), MERCHANT_CURRENCY),
  ...(full
    ? {
        balances: [...customer.balances]
          .filter(([, value]) => value.gt(0))
          .map(([gate, value]) => originalBase(value, gateByName.get(gate)!.ticker)),
      }
    : {}),
});

const renderTransaction = (tx: TransactionRec) => {
  const gate = gateByName.get(tx.gate)!;
  return {
    id: tx.id,
    gate: tx.gate,
    type: tx.type,
    amounts: {
      original: { currency: gate.ticker, value: fmt(tx.amount, gate.decimals) },
      base: { currency: MERCHANT_CURRENCY, value: Number(fmt(convert(tx.amount, gate.ticker, MERCHANT_CURRENCY), FIAT_DECIMALS)) },
    },
    reference: { type: tx.referenceType, id: tx.referenceId },
    created_at: iso(tx.createdAt),
  };
};

const renderWithdrawal = (withdrawal: WithdrawalRec) => ({
  id: withdrawal.id,
  status: withdrawal.status,
  created_at: iso(withdrawal.createdAt),
  amount: fmt(withdrawal.amount, FIAT_DECIMALS),
  fees: {
    network: fmt(withdrawal.networkFee, FIAT_DECIMALS),
    service: fmt(withdrawal.serviceFee, FIAT_DECIMALS),
    total: fmt(withdrawal.networkFee.plus(withdrawal.serviceFee), FIAT_DECIMALS),
  },
  currency: 'EUR',
  gate: withdrawal.gate,
  iban: withdrawal.iban,
  bic: withdrawal.bic,
  account_name: withdrawal.accountName,
  txid: withdrawal.txid,
});

let lastTick = 0;

const tick = () => {
  lastTick = Math.max(Date.now(), lastTick + 1);
  return new Date(lastTick);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const signWebhook = (secret: string, timestamp: string, url: string, body: string) =>
  createHmac('sha256', secret).update(`${timestamp}POST${url}${body}`).digest('hex');

const deliverWebhook = (account: Account, url: string | null, type: string, data: Record<string, unknown>) => {
  if (!url) return;
  const body = JSON.stringify({ type, timestamp: Math.floor(Date.now() / 1000), data });
  void (async () => {
    for (let attempt = 0; attempt <= WEBHOOK_RETRY_DELAYS_MS.length; attempt += 1) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const record: WebhookAttempt = { type, url, attempt: attempt + 1, status: null, error: null, at: new Date().toISOString(), body };
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-timestamp': timestamp,
            'x-signature': signWebhook(account.notificationSecret, timestamp, url, body),
          },
          body,
          signal: AbortSignal.timeout(2000),
        });
        record.status = response.status;
        account.webhooks.push(record);
        if (response.status >= 200 && response.status < 300) return;
      } catch (error) {
        record.error = error instanceof Error ? error.message : String(error);
        account.webhooks.push(record);
      }
      const delay = WEBHOOK_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) return;
      await sleep(delay);
    }
  })();
};

const invoiceWebhookUrl = (account: Account, invoice: InvoiceRec) => invoice.settings.notificationUrl ?? account.notificationUrl;

const setInvoiceStatus = (account: Account, invoice: InvoiceRec, status: string) => {
  if (invoice.status === status) return;
  invoice.status = status;
  if (status === 'done' && !invoice.credited) {
    invoice.credited = true;
    invoice.completedAt = tick();
    const figures = invoiceFigures(invoice);
    const feePayment = convert(figures.fee, invoice.currency, figures.ticker!);
    const credit = invoice.paid.minus(feePayment).toDecimalPlaces(decimalsOfTicker(figures.ticker!), Decimal.ROUND_DOWN);
    if (invoice.customerId) {
      const customer = account.customers.get(invoice.customerId)!;
      addTo(customer.balances, invoice.gate!, credit);
      customer.transactions.push({
        id: ulid(),
        gate: invoice.gate!,
        type: 'invoice',
        amount: credit,
        referenceType: 'invoice',
        referenceId: invoice.id,
        createdAt: tick(),
      });
    } else {
      addTo(account.balances, invoice.gate!, credit);
    }
  }
  deliverWebhook(account, invoiceWebhookUrl(account, invoice), 'invoice_status_changed', { invoice: renderInvoice(invoice) });
};

const allowance = (invoice: InvoiceRec, requestedPayment: Decimal, ticker: string) => {
  if (invoice.settings.underpaidFixed !== null) return convert(new Decimal(invoice.settings.underpaidFixed), invoice.currency, ticker);
  return requestedPayment.mul(invoice.settings.underpaid).div(100);
};

const settlePayment = (account: Account, invoice: InvoiceRec, confirmed: boolean) => {
  const figures = invoiceFigures(invoice);
  const requested = figures.requestedPayment!;
  if (invoice.paid.lt(requested.minus(allowance(invoice, requested, figures.ticker!)))) {
    setInvoiceStatus(account, invoice, 'partially_paid');
    return;
  }
  if (!confirmed) {
    setInvoiceStatus(account, invoice, 'confirming');
    return;
  }
  setInvoiceStatus(account, invoice, invoice.paid.gt(requested) ? 'overpaid' : 'done');
};

const assignInvoiceAddress = (account: Account, invoice: InvoiceRec) => {
  if (invoice.address) return;
  const gate = gateByName.get(invoice.gate!)!;
  const generated = generateAddress(gate);
  const address: AddressRec = {
    id: ulid(),
    type: 'merchant_deposit',
    reference: `invoice:${invoice.id}`,
    gate: gate.name,
    address: generated.address,
    memo: generated.memo,
    customerId: invoice.customerId,
    createdAt: tick(),
  };
  invoice.addressId = address.id;
  invoice.address = address.address;
  invoice.memo = address.memo;
};

const byNewest = <T extends { createdAt: Date }>(items: Iterable<T>) =>
  [...items].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

type Query = URLSearchParams;

const listParam = (query: Query, name: string) => [...query.getAll(`${name}[]`), ...query.getAll(name)];

const pageParams = (query: Query, v: Validation, max: number, fallback: number, withOffset: boolean) => {
  let limit = fallback;
  let offset = 0;
  const rawLimit = query.get('limit');
  if (rawLimit !== null) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > max) {
      v.add('limit', `The limit field must be between 1 and ${max}.`);
    } else limit = Number(rawLimit);
  }
  const rawOffset = query.get('offset');
  if (withOffset && rawOffset !== null) {
    if (!/^\d+$/.test(rawOffset)) v.add('offset', 'The offset field must be at least 0.');
    else offset = Number(rawOffset);
  }
  return { limit, offset };
};

const dateRange = (query: Query, v: Validation, fromName: string, toName: string, format: 'date' | 'date-time') => {
  const re = format === 'date' ? DATE_RE : DATE_TIME_RE;
  const parse = (name: string, endOfDay: boolean) => {
    const raw = query.get(name);
    if (raw === null) return null;
    if (!re.test(raw)) {
      v.add(name, `The ${name} field must match the format ${format === 'date' ? 'Y-m-d' : 'Y-m-d\\TH:i:sP'}.`);
      return null;
    }
    const date = new Date(format === 'date' ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : raw);
    return date;
  };
  return { from: parse(fromName, false), to: parse(toName, true) };
};

const inRange = (date: Date, range: { from: Date | null; to: Date | null }) =>
  (!range.from || date >= range.from) && (!range.to || date <= range.to);

const requirePermission = (account: Account, permission: string, ip: string): Reply | null => {
  if (!account.permissions.has(permission)) return dataError(403, MESSAGES.forbidden);
  if (IP_RESTRICTED.has(permission) && !account.allowedIps.includes(ip)) return dataError(403, MESSAGES.ipNotAllowed);
  return null;
};

const isHttpsOrAllowed = (account: Account, url: string) =>
  url.startsWith('https://') || (account.allowInsecureWebhooks && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url));

type Ctx = { account: Account; query: Query; body: unknown; ip: string; params: Record<string, string> };

const handlers: Array<{ method: string; pattern: RegExp; keys: string[]; handle: (ctx: Ctx) => Reply }> = [];

const route = (method: string, path: string, handle: (ctx: Ctx) => Reply) => {
  const keys: string[] = [];
  const pattern = new RegExp(`^${path.replace(/\{(\w+)\}/g, (_, key: string) => (keys.push(key), '([^/]+)'))}$`);
  handlers.push({ method, pattern, keys, handle });
};

route('GET', '/api/v1/gates', ({ account }) =>
  ok({
    data: cryptoGates()
      .filter((gate) => account.profile.gates.includes(gate.name))
      .map((gate) => ({
        name: gate.name,
        ticker: gate.ticker,
        title: gate.title,
        network: gate.network,
        deposit_enabled: gate.depositEnabled,
        withdrawal_enabled: gate.withdrawalEnabled,
        deposit_fee: gate.depositFee,
        withdrawal_fee: gate.withdrawalFee,
        withdrawal_min: gate.min,
        withdrawal_max: gate.max,
        memo: gate.memo,
        decimals: gate.decimals,
        explorer_address_link: `${gate.explorer}/address/%address%`,
        explorer_tx_link: `${gate.explorer}/tx/%hash%`,
      })),
  }),
);

route('GET', '/api/v1/rate', ({ query }) => {
  const from = query.get('from');
  const to = query.get('to');
  const rate = from && to ? rateBetween(from, to) : null;
  if (!from || !to || !rate) return dataError(400, MESSAGES.badRequest);
  return ok({ data: { from: from.toUpperCase(), to: to.toUpperCase(), rate: trim(rate, 12) } });
});

route('GET', '/api/v1/balance', ({ account }) =>
  ok({ data: GATES.map((gate) => ({ gate: gate.name, balance: fmt(balanceOf(account.balances, gate.name), gate.decimals) })) }),
);

const parseConversion = (body: unknown) => {
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const gateFrom = typeof input.gate_from === 'string' ? gateByName.get(input.gate_from) : undefined;
  const gateTo = typeof input.gate_to === 'string' ? gateByName.get(input.gate_to) : undefined;
  if (!gateFrom) v.add('gate_from', 'The selected gate from is invalid.');
  if (!gateTo) v.add('gate_to', 'The selected gate to is invalid.');
  if (gateFrom && gateTo && gateFrom.name === gateTo.name) v.add('gate_to', 'The gate to and gate from must be different.');
  const amount = input.amount === undefined ? null : parseAmount(input.amount);
  if (input.amount === undefined) v.add('amount', 'The amount field is required.');
  else if (!amount || amount.lte(0)) v.add('amount', 'The amount field must be greater than 0.');
  else if (gateFrom && amount.decimalPlaces() > gateFrom.decimals)
    v.add('amount', `The amount field must have at most ${gateFrom.decimals} decimal places.`);
  const comment = optionalString(v, input, 'comment');
  return { v, gateFrom, gateTo, amount, comment };
};

const conversionQuote = (from: GateDef, to: GateDef, amount: Decimal) => {
  const rate = rateBetween(from.ticker, to.ticker)!;
  const gross = amount.mul(rate).toDecimalPlaces(to.decimals, Decimal.ROUND_DOWN);
  const fee = gross.mul(CONVERSION_FEE_PERCENT).div(100).toDecimalPlaces(to.decimals, Decimal.ROUND_UP);
  return { rate, gross, fee };
};

route('POST', '/api/v1/balance/convert/amounts', ({ account, body }) => {
  const { v, gateFrom, gateTo, amount } = parseConversion(body);
  if (v.failed) return v.reply();
  const available = balanceOf(account.balances, gateFrom!.name);
  if (amount!.gt(available)) return dataError(400, 'Insufficient balance.');
  const quote = conversionQuote(gateFrom!, gateTo!, amount!);
  return ok({
    data: {
      from: { original: moneyOf(amount!, gateFrom!.ticker) },
      to: { original: moneyOf(quote.gross.minus(quote.fee), gateTo!.ticker) },
      fee: { original: moneyOf(quote.fee, gateTo!.ticker) },
      max: { original: moneyOf(available, gateFrom!.ticker) },
      rate: trim(quote.rate),
    },
  });
});

const executeConversion = (
  account: Account,
  from: GateDef,
  to: GateDef,
  amount: Decimal,
  description: string | null,
  reference: ConversionRec['reference'],
) => {
  const quote = conversionQuote(from, to, amount);
  addTo(account.balances, from.name, amount.neg());
  addTo(account.balances, to.name, quote.gross.minus(quote.fee));
  const conversion: ConversionRec = {
    id: ulid(),
    createdAt: tick(),
    gateFrom: from.name,
    gateTo: to.name,
    amountFrom: amount,
    amountTo: quote.gross,
    fee: quote.fee,
    rate: quote.rate,
    description,
    reference,
  };
  account.conversions.set(conversion.id, conversion);
  return conversion;
};

route('POST', '/api/v1/balance/convert', ({ account, body, ip }) => {
  const denied = requirePermission(account, 'balance:convert', ip);
  if (denied) return denied;
  const { v, gateFrom, gateTo, amount, comment } = parseConversion(body);
  if (v.failed) return v.reply();
  if (amount!.gt(balanceOf(account.balances, gateFrom!.name))) return dataError(400, 'Insufficient balance.');
  return ok({ data: renderConversion(executeConversion(account, gateFrom!, gateTo!, amount!, comment, null)) });
});

route('GET', '/api/v1/balance/conversion/{id}', ({ account, params }) => {
  const conversion = account.conversions.get(params.id!);
  return conversion ? ok({ data: renderConversion(conversion) }) : messageError(404, MESSAGES.notFound);
});

const FEE_TYPES = ['on_top', 'included'];

route('POST', '/api/v1/invoices', ({ account, body }) => {
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const settingsInput = isObject(input.settings) ? input.settings : {};
  if (input.settings !== undefined && input.settings !== null && !isObject(input.settings)) v.add('settings', 'The settings field must be an object.');
  const currency =
    settingsInput.currency === undefined || settingsInput.currency === null
      ? account.profile.currency
      : String(settingsInput.currency).toUpperCase();
  if (!priceOf(currency)) v.add('settings.currency', 'The selected settings.currency is invalid.');
  const amount = input.amount === undefined || input.amount === null ? null : parseAmount(input.amount);
  if (input.amount === undefined || input.amount === null) v.add('amount', 'The amount field is required.');
  else if (!amount) v.add('amount', 'The amount field must be a number.');
  else if (priceOf(currency)) {
    const inEur = convert(amount, currency, MERCHANT_CURRENCY);
    if (inEur.lt(1) || inEur.gt(50000)) v.add('amount', 'The amount must be between 1 EUR and 50000 EUR.');
    if (amount.decimalPlaces() > decimalsOfTicker(currency)) v.add('amount', `The amount field must have at most ${decimalsOfTicker(currency)} decimal places.`);
  }
  const reference = optionalString(v, input, 'reference');
  const description = optionalString(v, input, 'description');
  const email = optionalString(v, input, 'email');
  if (email !== null && !EMAIL_RE.test(email)) v.add('email', 'The email field must be a valid email address.');
  const backUrl = optionalString(v, input, 'back_url');
  const successUrl = optionalString(v, input, 'success_url');
  for (const [field, value] of [['back_url', backUrl], ['success_url', successUrl]] as const) {
    if (value !== null && !/^https?:\/\/[^\s]+$/.test(value)) v.add(field, `The ${field} field must be a valid URL.`);
  }
  const customerId = optionalString(v, input, 'customer_id');
  if (customerId !== null && !account.customers.has(customerId)) v.add('customer_id', 'The selected customer id is invalid.');
  let gates = account.profile.gates;
  if (settingsInput.gates !== undefined && settingsInput.gates !== null) {
    if (!Array.isArray(settingsInput.gates) || settingsInput.gates.length === 0) v.add('settings.gates', 'The settings.gates field must be a non-empty array.');
    else {
      for (const name of settingsInput.gates) {
        const gate = typeof name === 'string' ? gateByName.get(name) : undefined;
        if (!gate || gate.fiat) v.add('settings.gates', `The gate ${String(name)} is not supported.`);
      }
      gates = settingsInput.gates.map(String);
    }
  }
  const gateName = optionalString(v, input, 'gate');
  if (gateName !== null) {
    const gate = gateByName.get(gateName);
    if (!gate || gate.fiat || !account.profile.gates.includes(gate.name)) v.add('gate', 'The gate is not supported or not selected in the integration settings.');
    else if (!gate.depositEnabled) v.add('gate', 'The gate is currently not available for deposits.');
  }
  for (const field of ['service_fee', 'conversion_fee', 'network_fee']) {
    const value = settingsInput[field];
    if (value !== undefined && value !== null && !FEE_TYPES.includes(String(value))) v.add(`settings.${field}`, `The selected settings.${field} is invalid.`);
  }
  for (const field of ['autocomplete', 'autocomplete_overpaid']) {
    const value = settingsInput[field];
    if (value !== undefined && value !== null && typeof value !== 'boolean') v.add(`settings.${field}`, `The settings.${field} field must be true or false.`);
  }
  const underpaid = settingsInput.underpaid;
  const underpaidFixed = settingsInput.underpaid_fixed;
  const hasUnderpaid = underpaid !== undefined && underpaid !== null;
  const hasUnderpaidFixed = underpaidFixed !== undefined && underpaidFixed !== null;
  if (hasUnderpaid && hasUnderpaidFixed) v.add('settings.underpaid', 'The settings.underpaid and settings.underpaid_fixed fields cannot be sent together.');
  if (hasUnderpaid && (typeof underpaid !== 'number' || underpaid < 0 || underpaid > 99))
    v.add('settings.underpaid', 'The settings.underpaid field must be between 0 and 99.');
  if (hasUnderpaidFixed && (typeof underpaidFixed !== 'number' || underpaidFixed < 0))
    v.add('settings.underpaid_fixed', 'The settings.underpaid_fixed field must be at least 0.');
  const notificationUrl = settingsInput.notification_url;
  if (notificationUrl !== undefined && notificationUrl !== null && (typeof notificationUrl !== 'string' || !isHttpsOrAllowed(account, notificationUrl)))
    v.add('settings.notification_url', 'The settings.notification_url field must be a valid HTTPS URL.');
  if (v.failed) return v.reply();
  const fees = settingsInput as Record<string, string | null | undefined>;
  const now = tick();
  const invoice: InvoiceRec = {
    id: ulid(),
    status: 'new',
    reference,
    description,
    email,
    backUrl,
    successUrl,
    createdAt: now,
    expiresAt: new Date(now.getTime() + INVOICE_TTL_MS),
    completedAt: null,
    createdBy: 'api',
    currency,
    amount: amount!,
    gate: gateName,
    addressId: null,
    address: null,
    memo: null,
    txids: [],
    paid: new Decimal(0),
    credited: false,
    customerId,
    settings: {
      serviceFeeType: (fees.service_fee ?? account.profile.serviceFeeType) as 'on_top' | 'included',
      conversionFeeType: (fees.conversion_fee ?? account.profile.conversionFeeType) as 'on_top' | 'included',
      networkFeeType: (fees.network_fee ?? account.profile.networkFeeType) as 'on_top' | 'included',
      autocomplete: typeof settingsInput.autocomplete === 'boolean' ? settingsInput.autocomplete : account.profile.autocomplete,
      autocompleteOverpaid:
        typeof settingsInput.autocomplete_overpaid === 'boolean' ? settingsInput.autocomplete_overpaid : account.profile.autocompleteOverpaid,
      underpaid: hasUnderpaid ? (underpaid as number) : hasUnderpaidFixed ? 0 : account.profile.underpaid,
      underpaidFixed: hasUnderpaidFixed ? (underpaidFixed as number) : null,
      gates,
      notificationUrl: typeof notificationUrl === 'string' ? notificationUrl : null,
    },
  };
  if (invoice.settings.serviceFeeType === 'included' && invoiceFigures(invoice).final.lte(0)) {
    v.add('amount', 'The amount is too small to cover the fees.');
    return v.reply();
  }
  account.invoices.set(invoice.id, invoice);
  return ok({ data: renderInvoice(invoice) });
});

route('GET', '/api/v1/invoices', ({ account, query }) => {
  const v = new Validation();
  const { limit } = pageParams(query, v, 500, 50, false);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date-time');
  const statuses = listParam(query, 'status');
  const allowed = ['new', 'partially_paid', 'overpaid', 'confirming', 'expired', 'invalid', 'refunded', 'refund_requested', 'done', 'error', 'pending'];
  for (const status of statuses) if (!allowed.includes(status)) v.add('status', 'The selected status is invalid.');
  if (v.failed) return v.reply();
  const id = query.get('id');
  const reference = query.get('reference');
  const description = query.get('description');
  const items = byNewest(account.invoices.values()).filter(
    (invoice) =>
      (!id || invoice.id === id) &&
      (!reference || invoice.reference === reference) &&
      (!description || (invoice.description ?? '').includes(description)) &&
      (statuses.length === 0 || statuses.includes(invoice.status)) &&
      inRange(invoice.createdAt, range),
  );
  return ok({ data: items.slice(0, limit).map(renderInvoice) });
});

route('GET', '/api/v1/invoices/{id}', ({ account, params }) => {
  const invoice = account.invoices.get(params.id!);
  return invoice ? ok({ data: renderInvoice(invoice) }) : messageError(404, MESSAGES.notFound);
});

route('POST', '/api/v1/invoices/{id}/currency', ({ account, params, body }) => {
  const invoice = account.invoices.get(params.id!);
  if (!invoice) return messageError(404, MESSAGES.notFound);
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const gate = typeof input.gate === 'string' ? gateByName.get(input.gate) : undefined;
  if (input.gate === undefined) v.add('gate', 'The gate field is required.');
  else if (typeof input.gate === 'string' && input.gate.length > 255) v.add('gate', 'The gate field must not be greater than 255 characters.');
  else if (!gate || gate.fiat || !invoice.settings.gates.includes(gate.name)) v.add('gate', 'The selected gate is invalid.');
  if (v.failed) return v.reply();
  if (invoice.status !== 'new' || invoice.paid.gt(0)) return dataError(400, 'The invoice currency can only be changed for a new invoice.');
  if (invoice.gate !== gate!.name) {
    invoice.gate = gate!.name;
    invoice.address = null;
    invoice.addressId = null;
    invoice.memo = null;
  }
  return ok({ data: renderInvoice(invoice) });
});

route('GET', '/api/v1/invoices/{id}/address', ({ account, params }) => {
  const invoice = account.invoices.get(params.id!);
  if (!invoice) return messageError(404, MESSAGES.notFound);
  if (!invoice.gate) return dataError(400, 'The invoice currency is not selected.');
  if (!['new', 'partially_paid'].includes(invoice.status)) return dataError(400, 'The invoice is not awaiting payment.');
  assignInvoiceAddress(account, invoice);
  return ok({ data: renderInvoice(invoice) });
});

route('POST', '/api/v1/addresses', ({ account, body }) => {
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const gate = typeof input.gate === 'string' ? gateByName.get(input.gate) : undefined;
  if (input.gate === undefined) v.add('gate', 'The gate field is required.');
  else if (!gate) v.add('gate', 'The selected gate is invalid.');
  const type = input.type;
  if (type === undefined) v.add('type', 'The type field is required.');
  else if (type !== 'merchant_deposit' && type !== 'customer_deposit') v.add('type', 'The selected type is invalid.');
  const reference = optionalString(v, input, 'reference');
  const customerId = optionalString(v, input, 'customer_id');
  if (type === 'customer_deposit') {
    if (gate?.fiat) v.add('gate', 'A fiat gate cannot be used for customer deposits.');
    if (customerId === null) v.add('customer_id', 'The customer id field is required when type is customer_deposit.');
    else if (!account.customers.has(customerId)) v.add('customer_id', 'The selected customer id is invalid.');
  }
  if (type === 'merchant_deposit' && account.sandbox) v.add('type', 'The type merchant_deposit cannot be used in the Sandbox profile.');
  if (v.failed) return v.reply();
  const generated = generateAddress(gate!);
  const address: AddressRec = {
    id: ulid(),
    type: type as AddressRec['type'],
    reference,
    gate: gate!.name,
    address: generated.address,
    memo: generated.memo,
    customerId: type === 'customer_deposit' ? customerId : null,
    createdAt: tick(),
  };
  account.addresses.set(address.id, address);
  return ok({ data: renderAddress(address) });
});

route('GET', '/api/v1/addresses', ({ account, query }) => {
  const v = new Validation();
  const { limit, offset } = pageParams(query, v, 1000, 100, true);
  const range = dateRange(query, v, 'date_from', 'date_to', 'date-time');
  if (v.failed) return v.reply();
  const filters = ['id', 'gate', 'customer_id', 'address', 'reference'].map((key) => [key, query.get(key)] as const);
  const items = byNewest(account.addresses.values()).filter((address) => {
    const values: Record<string, string | null> = {
      id: address.id,
      gate: address.gate,
      customer_id: address.customerId,
      address: address.address,
      reference: address.reference,
    };
    return filters.every(([key, value]) => value === null || values[key] === value) && inRange(address.createdAt, range);
  });
  return ok({ data: items.slice(offset, offset + limit).map(renderAddress) });
});

route('GET', '/api/v1/addresses/{id}', ({ account, params }) => {
  const address = account.addresses.get(params.id!);
  return address ? ok({ data: renderAddress(address) }) : messageError(404, MESSAGES.notFound);
});

route('POST', '/api/v1/customers', ({ account, body, ip }) => {
  const denied = requirePermission(account, 'recurring_payments', ip);
  if (denied) return denied;
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const email = input.email;
  if (email === undefined || email === null) v.add('email', 'The email field is required.');
  else if (typeof email !== 'string' || !EMAIL_RE.test(email)) v.add('email', 'The email field must be a valid email address.');
  else if ([...account.customers.values()].some((customer) => customer.email.toLowerCase() === email.toLowerCase()))
    v.add('email', 'The email has already been taken.');
  const name = optionalString(v, input, 'name');
  if (v.failed) return v.reply();
  const customer: CustomerRec = { id: ulid(), email: email as string, name, createdAt: tick(), balances: new Map(), transactions: [] };
  account.customers.set(customer.id, customer);
  return ok({ data: renderCustomer(customer, true) });
});

route('GET', '/api/v1/customers', ({ account, query }) => {
  if (!account.permissions.has('recurring_payments')) return dataError(403, MESSAGES.forbidden);
  const v = new Validation();
  const { limit, offset } = pageParams(query, v, 1000, 100, true);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date-time');
  if (v.failed) return v.reply();
  const id = query.get('id');
  const email = query.get('email');
  const name = query.get('name');
  const items = byNewest(account.customers.values()).filter(
    (customer) =>
      (!id || customer.id === id) &&
      (!email || customer.email.toLowerCase() === email.toLowerCase()) &&
      (!name || (customer.name ?? '').toLowerCase().includes(name.toLowerCase())) &&
      inRange(customer.createdAt, range),
  );
  return ok({ data: items.slice(offset, offset + limit).map((customer) => renderCustomer(customer, false)) });
});

route('GET', '/api/v1/customers/{id}', ({ account, params }) => {
  if (!account.permissions.has('recurring_payments')) return dataError(403, MESSAGES.forbidden);
  const customer = account.customers.get(params.id!);
  return customer ? ok({ data: renderCustomer(customer, true) }) : messageError(404, MESSAGES.notFound);
});

route('GET', '/api/v1/customers/{id}/transactions', ({ account, params, query }) => {
  if (!account.permissions.has('recurring_payments')) return dataError(403, MESSAGES.forbidden);
  const customer = account.customers.get(params.id!);
  if (!customer) return messageError(404, MESSAGES.notFound);
  const v = new Validation();
  const { limit, offset } = pageParams(query, v, 1000, 100, true);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date-time');
  const types = listParam(query, 'type');
  const allowed = [
    'conversion_deposit',
    'conversion_fee',
    'conversion_withdrawal',
    'custom_minus',
    'custom_plus',
    'invoice',
    'merchant_debit',
    'merchant_credit',
    'network_fee',
    'payout',
    'refund',
    'service_fee',
  ];
  for (const type of types) if (!allowed.includes(type)) v.add('type', 'The selected type is invalid.');
  if (v.failed) return v.reply();
  const gate = query.get('gate');
  const items = byNewest(customer.transactions).filter(
    (tx) => (!gate || tx.gate === gate) && (types.length === 0 || types.includes(tx.type)) && inRange(tx.createdAt, range),
  );
  return ok({ data: items.slice(offset, offset + limit).map(renderTransaction) });
});

const balanceChange = (direction: 'credit' | 'debit') => ({ account, params, body, ip }: Ctx): Reply => {
  const denied = requirePermission(account, 'recurring_payments', ip);
  if (denied) return denied;
  const customer = account.customers.get(params.id!);
  if (!customer) return messageError(404, MESSAGES.notFound);
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const gate = typeof input.gate === 'string' ? gateByName.get(input.gate) : undefined;
  if (input.gate === undefined) v.add('gate', 'The gate field is required.');
  else if (!gate || gate.fiat) v.add('gate', 'The selected gate is invalid.');
  const amount = input.amount === undefined ? null : parseAmount(input.amount);
  if (input.amount === undefined) v.add('amount', 'The amount field is required.');
  else if (!amount || amount.lte(0)) v.add('amount', 'The amount field must be greater than 0.');
  else if (gate && amount.decimalPlaces() > gate.decimals) v.add('amount', `The amount field must have at most ${gate.decimals} decimal places.`);
  optionalString(v, input, 'comment');
  if (!v.failed && direction === 'debit' && amount!.gt(balanceOf(customer.balances, gate!.name)))
    v.add('amount', 'The amount exceeds the customer balance.');
  if (v.failed) return v.reply();
  addTo(customer.balances, gate!.name, direction === 'credit' ? amount! : amount!.neg());
  customer.transactions.push({
    id: ulid(),
    gate: gate!.name,
    type: direction === 'credit' ? 'custom_plus' : 'custom_minus',
    amount: amount!,
    referenceType: null,
    referenceId: null,
    createdAt: tick(),
  });
  return ok([]);
};

route('POST', '/api/v1/customers/{id}/credit', balanceChange('credit'));
route('POST', '/api/v1/customers/{id}/debit', balanceChange('debit'));

const validatePayoutRow = (
  v: Validation,
  input: Record<string, unknown>,
  prefix: string,
  memoMustBePresent: boolean,
): { gate?: GateDef; amount: Decimal | null; address: string | null; memo: string | null } => {
  const key = (field: string) => (prefix ? `${prefix}.${field}` : field);
  const gate = typeof input.gate === 'string' ? gateByName.get(input.gate) : undefined;
  if (input.gate === undefined) v.add(key('gate'), 'The gate field is required.');
  else if (!gate || gate.fiat) v.add(key('gate'), 'The selected gate is invalid.');
  else if (!gate.withdrawalEnabled) v.add(key('gate'), 'The gate is currently not available for withdrawal.');
  const amount = input.amount === undefined ? null : parseAmount(input.amount);
  if (input.amount === undefined) v.add(key('amount'), 'The amount field is required.');
  else if (!amount || amount.lte(0)) v.add(key('amount'), 'The amount field must be greater than 0.');
  else if (gate) {
    if (amount.decimalPlaces() > gate.decimals) v.add(key('amount'), `The amount field must have at most ${gate.decimals} decimal places.`);
    else if (amount.lt(gate.min) || amount.gt(gate.max)) v.add(key('amount'), `The amount must be between ${gate.min} and ${gate.max} ${gate.ticker}.`);
  }
  const address = typeof input.address === 'string' ? input.address : null;
  if (input.address === undefined) v.add(key('address'), 'The address field is required.');
  else if (address === null || (gate && !gate.addressRe.test(address))) v.add(key('address'), 'The address is not valid for the selected gate.');
  if (memoMustBePresent && !('memo' in input)) v.add(key('memo'), 'The memo field must be present.');
  const memo = typeof input.memo === 'string' && input.memo.length > 0 ? input.memo : null;
  if (gate?.memoRe && (!memo || !gate.memoRe.test(memo))) v.add(key('memo'), 'The memo is required for the selected gate.');
  if (gate && !gate.memoRe && memo) v.add(key('memo'), 'The selected gate does not support memo.');
  return { gate, amount, address, memo };
};

const hold = (account: Account, gate: string, amount: Decimal) => {
  addTo(account.balances, gate, amount.neg());
  addTo(account.holds, gate, amount);
};

const releaseHold = (account: Account, payout: PayoutRec, refund: boolean) => {
  const total = payout.amount.plus(payout.networkFee);
  addTo(account.holds, payout.gate, total.neg());
  if (refund) addTo(account.balances, payout.gate, total);
};

route('POST', '/api/v1/payouts', ({ account, body, ip }) => {
  const denied = requirePermission(account, 'payout:create', ip);
  if (denied) return denied;
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const row = validatePayoutRow(v, input, '', true);
  const description = optionalString(v, input, 'description');
  const customerId = optionalString(v, input, 'customer_id');
  if (customerId !== null && !account.customers.has(customerId)) v.add('customer_id', 'The selected customer id is invalid.');
  if (input.self_transfer !== undefined && input.self_transfer !== null && typeof input.self_transfer !== 'boolean')
    v.add('self_transfer', 'The self transfer field must be true or false.');
  const conversionGates = Array.isArray(input.conversion_gates) ? input.conversion_gates.map(String) : [];
  if (input.conversion_gates !== undefined && !Array.isArray(input.conversion_gates)) v.add('conversion_gates', 'The conversion gates field must be an array.');
  for (const name of conversionGates) if (!gateByName.has(name)) v.add('conversion_gates', `The conversion gate ${name} is invalid.`);
  const preConversion = input.pre_conversion_enabled;
  if (preConversion === false && conversionGates.length > 0)
    v.add('conversion_gates', 'The conversion gates field is prohibited when pre conversion enabled is false.');
  const settingsInput = isObject(input.settings) ? input.settings : {};
  const notificationUrl = typeof settingsInput.notification_url === 'string' ? settingsInput.notification_url : null;
  if (notificationUrl !== null && !isHttpsOrAllowed(account, notificationUrl))
    v.add('settings.notification_url', 'The settings.notification_url field must be a valid HTTPS URL.');
  if (v.failed) return v.reply();
  if (conversionGates.length > 0 && !account.permissions.has('balance:convert')) return dataError(403, MESSAGES.forbidden);
  const gate = row.gate!;
  const need = row.amount!.plus(gate.withdrawalFee);
  const payout: PayoutRec = {
    id: ulid(),
    status: 'new',
    gate: gate.name,
    amount: row.amount!,
    address: row.address!,
    memo: row.memo,
    selfTransfer: input.self_transfer === true,
    description,
    createdAt: tick(),
    txid: null,
    networkFee: new Decimal(gate.withdrawalFee),
    customerId,
    notificationUrl,
    conversionId: null,
    massPayoutId: null,
  };
  const available = balanceOf(account.balances, gate.name);
  if (available.lt(need)) {
    const sources = preConversion === false ? [] : conversionGates.length > 0 ? conversionGates : account.permissions.has('balance:convert') ? account.preConversionGates : [];
    const shortfall = need.minus(available);
    let funded = false;
    for (const name of sources) {
      const source = gateByName.get(name)!;
      if (source.name === gate.name) continue;
      const rate = rateBetween(gate.ticker, source.ticker)!;
      const required = shortfall
        .mul(rate)
        .mul(1 + CONVERSION_FEE_PERCENT / 100)
        .mul(1.001)
        .toDecimalPlaces(source.decimals, Decimal.ROUND_UP);
      if (balanceOf(account.balances, source.name).gte(required)) {
        const conversion = executeConversion(account, source, gate, required, null, { type: 'payout', id: payout.id });
        payout.conversionId = conversion.id;
        funded = true;
        break;
      }
    }
    if (!funded) {
      v.add('amount', 'The amount exceeds the available gate balance.');
      return v.reply();
    }
  }
  hold(account, gate.name, need);
  account.payouts.set(payout.id, payout);
  return ok({ data: renderPayout(payout) });
});

route('GET', '/api/v1/payouts', ({ account, query }) => {
  if (!account.permissions.has('payout:get')) return dataError(403, MESSAGES.forbidden);
  const v = new Validation();
  const { limit } = pageParams(query, v, 500, 50, false);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date');
  const statuses = listParam(query, 'status');
  const allowed = ['approved', 'confirming', 'done', 'error', 'new', 'pending', 'queue', 'rejected'];
  for (const status of statuses) if (!allowed.includes(status)) v.add('status', 'The selected status is invalid.');
  if (v.failed) return v.reply();
  const match = (key: string, value: string | null) => {
    const expected = query.get(key);
    return expected === null || expected === value;
  };
  const items = byNewest(account.payouts.values()).filter(
    (payout) =>
      match('id', payout.id) &&
      match('gate', payout.gate) &&
      match('address', payout.address) &&
      match('memo', payout.memo) &&
      match('txid', payout.txid) &&
      (statuses.length === 0 || statuses.includes(payout.status)) &&
      inRange(payout.createdAt, range),
  );
  return ok({ data: items.slice(0, limit).map(renderPayout) });
});

route('GET', '/api/v1/payouts/{id}', ({ account, params }) => {
  if (!account.permissions.has('payout:get')) return dataError(403, MESSAGES.forbidden);
  const payout = account.payouts.get(params.id!);
  return payout ? ok({ data: renderPayout(payout) }) : messageError(404, MESSAGES.notFound);
});

route('POST', '/api/v1/payouts/validate-address', ({ body }) => {
  const v = new Validation();
  const input = isObject(body) ? body : {};
  const gate = typeof input.gate === 'string' ? gateByName.get(input.gate) : undefined;
  if (input.gate === undefined) v.add('gate', 'The gate field is required.');
  else if (!gate || gate.fiat) v.add('gate', 'The selected gate is invalid.');
  if (typeof input.address !== 'string') v.add('address', 'The address field is required.');
  if (v.failed) return v.reply();
  const address = input.address as string;
  const memo = typeof input.memo === 'string' && input.memo.length > 0 ? input.memo : null;
  const errors: string[] = [];
  const addressValid = gate!.addressRe.test(address);
  if (!addressValid) errors.push(`The address is not a valid ${gate!.title} address.`);
  let memoValid = true;
  if (gate!.memoRe) {
    memoValid = memo !== null && gate!.memoRe.test(memo);
    if (!memoValid) errors.push('The memo is required and must be numeric for the selected gate.');
  } else if (memo !== null) {
    memoValid = false;
    errors.push('The selected gate does not support memo.');
  }
  return ok({ data: { gate: gate!.name, address, memo, address_is_valid: addressValid, memo_is_valid: memoValid, errors } });
});

route('POST', '/api/v1/mass-payouts', ({ account, body, ip }) => {
  const denied = requirePermission(account, 'mass_payout:create', ip);
  if (denied) return denied;
  const input = isObject(body) ? body : {};
  const v = new Validation();
  if (!Array.isArray(input.data) || input.data.length === 0) v.add('data', 'The data field is required and must contain at least one row.');
  else if (input.data.length > MASS_PAYOUT_MAX_ROWS) v.add('data', `The data field must not have more than ${MASS_PAYOUT_MAX_ROWS} items.`);
  if (v.failed) return v.reply();
  const rows = (input.data as unknown[]).map((row) => (isObject(row) ? row : {}));
  const mass: MassPayoutRec = { id: ulid(), status: 'new', errors: [], data: [], payoutIds: [], createdAt: tick() };
  const parsed = rows.map((row, index) => {
    const rowValidation = new Validation();
    const result = validatePayoutRow(rowValidation, row, '', false);
    for (const [column, messages] of Object.entries(rowValidation.errors)) {
      const value = row[column];
      for (let i = 0; i < messages.length; i += 1)
        mass.errors.push({ index, column, value: value === undefined || value === null ? null : String(value), error: true, row });
    }
    mass.data.push({
      gate: String(row.gate ?? ''),
      amount: result.amount && result.gate ? fmt(result.amount, result.gate.decimals) : String(row.amount ?? '0'),
      address: String(row.address ?? ''),
      memo: result.memo,
    });
    return result;
  });
  if (mass.errors.length === 0) {
    const needByGate = new Map<string, Decimal>();
    for (const row of parsed) addTo(needByGate, row.gate!.name, row.amount!.plus(row.gate!.withdrawalFee));
    for (const [gate, need] of needByGate) {
      if (balanceOf(account.balances, gate).lt(need)) {
        parsed.forEach((row, index) => {
          if (row.gate!.name === gate) mass.errors.push({ index, column: 'amount', value: mass.data[index]!.amount, error: true, row: rows[index]! });
        });
      }
    }
  }
  if (mass.errors.length > 0) {
    mass.status = 'not_valid';
  } else {
    mass.status = 'pending';
    for (const row of parsed) {
      const payout: PayoutRec = {
        id: ulid(),
        status: 'new',
        gate: row.gate!.name,
        amount: row.amount!,
        address: row.address!,
        memo: row.memo,
        selfTransfer: false,
        description: null,
        createdAt: tick(),
        txid: null,
        networkFee: new Decimal(row.gate!.withdrawalFee),
        customerId: null,
        notificationUrl: null,
        conversionId: null,
        massPayoutId: mass.id,
      };
      hold(account, payout.gate, payout.amount.plus(payout.networkFee));
      account.payouts.set(payout.id, payout);
      mass.payoutIds.push(payout.id);
    }
  }
  account.massPayouts.set(mass.id, mass);
  return ok({ data: renderMassPayout(account, mass) });
});

route('GET', '/api/v1/mass-payouts', ({ account, query }) => {
  if (!account.permissions.has('mass_payout:get')) return dataError(403, MESSAGES.forbidden);
  const v = new Validation();
  const { limit } = pageParams(query, v, 500, 50, false);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date-time');
  const statuses = listParam(query, 'status');
  if (v.failed) return v.reply();
  const address = query.get('address');
  const memo = query.get('memo');
  const items = byNewest(account.massPayouts.values()).filter(
    (mass) =>
      (statuses.length === 0 || statuses.includes(mass.status)) &&
      (!address || mass.data.some((row) => row.address === address)) &&
      (!memo || mass.data.some((row) => row.memo === memo)) &&
      inRange(mass.createdAt, range),
  );
  return ok({ data: items.slice(0, limit).map((mass) => renderMassPayout(account, mass)) });
});

route('GET', '/api/v1/mass-payouts/{id}', ({ account, params }) => {
  if (!account.permissions.has('mass_payout:get')) return dataError(403, MESSAGES.forbidden);
  const mass = account.massPayouts.get(params.id!);
  return mass ? ok({ data: renderMassPayout(account, mass) }) : messageError(404, MESSAGES.notFound);
});

route('GET', '/api/v1/withdrawals', ({ account, query }) => {
  if (!account.permissions.has('withdrawal:get')) return messageError(403, MESSAGES.forbidden);
  const v = new Validation();
  const { limit } = pageParams(query, v, 500, 50, false);
  const range = dateRange(query, v, 'created_from', 'created_to', 'date');
  const statuses = listParam(query, 'status');
  if (v.failed) return v.reply();
  const match = (key: string, value: string | null) => {
    const expected = query.get(key);
    return expected === null || expected === value;
  };
  const items = byNewest(account.withdrawals.values()).filter(
    (w) =>
      match('id', w.id) &&
      match('gate', w.gate) &&
      match('txid', w.txid) &&
      match('iban', w.iban) &&
      (statuses.length === 0 || statuses.includes(w.status)) &&
      inRange(w.createdAt, range),
  );
  return ok({ data: items.slice(0, limit).map(renderWithdrawal) });
});

route('GET', '/api/v1/withdrawals/{id}', ({ account, params }) => {
  if (!account.permissions.has('withdrawal:get')) return messageError(403, MESSAGES.forbidden);
  const withdrawal = account.withdrawals.get(params.id!);
  return withdrawal ? ok({ data: renderWithdrawal(withdrawal) }) : messageError(404, MESSAGES.notFound);
});

const createAccount = (input: Record<string, unknown>) => {
  const permissions = Array.isArray(input.permissions) ? input.permissions.map(String) : [...PERMISSIONS];
  const balances = new Map<string, Decimal>();
  if (isObject(input.balances)) for (const [gate, value] of Object.entries(input.balances)) balances.set(gate, new Decimal(String(value)));
  const account: Account = {
    apiKey: `pk_${randomBytes(12).toString('hex')}`,
    secretKey: `sk_${randomBytes(24).toString('hex')}`,
    notificationSecret: `ns_${randomBytes(24).toString('hex')}`,
    permissions: new Set(permissions),
    allowedIps: Array.isArray(input.allowedIps) ? input.allowedIps.map(String) : ['127.0.0.1'],
    sandbox: input.sandbox !== false,
    notificationUrl: typeof input.notificationUrl === 'string' ? input.notificationUrl : null,
    allowInsecureWebhooks: input.allowInsecureWebhooks !== false,
    rateLimit: typeof input.rateLimit === 'number' ? input.rateLimit : 600,
    windowStart: Date.now(),
    windowCount: 0,
    preConversionGates: Array.isArray(input.preConversionGates) ? input.preConversionGates.map(String) : [],
    profile: {
      currency: MERCHANT_CURRENCY,
      serviceFeeType: 'included',
      conversionFeeType: 'included',
      networkFeeType: 'included',
      autocomplete: false,
      autocompleteOverpaid: false,
      underpaid: 0,
      gates: cryptoGates().map((gate) => gate.name),
      ...(isObject(input.profile) ? (input.profile as Partial<Profile>) : {}),
    },
    balances,
    holds: new Map(),
    invoices: new Map(),
    addresses: new Map(),
    payouts: new Map(),
    massPayouts: new Map(),
    conversions: new Map(),
    customers: new Map(),
    withdrawals: new Map(),
    webhooks: [],
  };
  const withdrawals = Array.isArray(input.withdrawals) ? input.withdrawals : [];
  withdrawals.forEach((raw, index) => {
    const w = isObject(raw) ? raw : {};
    const record: WithdrawalRec = {
      id: ulid(),
      status: typeof w.status === 'string' ? w.status : 'done',
      createdAt: typeof w.createdAt === 'string' ? new Date(w.createdAt) : new Date(Date.now() - index * 1000),
      amount: new Decimal(String(w.amount ?? '100')),
      networkFee: new Decimal(0),
      serviceFee: new Decimal(String(w.serviceFee ?? '1')),
      gate: 'eur',
      iban: typeof w.iban === 'string' ? w.iban : 'LT601010012345678901',
      bic: typeof w.bic === 'string' ? w.bic : null,
      accountName: typeof w.accountName === 'string' ? w.accountName : null,
      txid: w.status === 'done' || w.status === undefined ? `SEPA${randomFrom('0123456789', 12)}` : null,
    };
    account.withdrawals.set(record.id, record);
  });
  accounts.set(account.apiKey, account);
  return account;
};

const ownerOf = (apiKey: unknown) => (typeof apiKey === 'string' ? accounts.get(apiKey) : undefined);

const control = (method: string, path: string, query: Query, body: unknown): Reply | null => {
  const input = isObject(body) ? body : {};
  if (method === 'GET' && path === '/__mock/health') return ok({ status: 'ok' });
  if (method === 'POST' && path === '/__mock/accounts') {
    const account = createAccount(input);
    return ok({ apiKey: account.apiKey, secretKey: account.secretKey, notificationSecret: account.notificationSecret });
  }
  if (method === 'GET' && path === '/__mock/webhooks') {
    const account = accounts.get(query.get('apiKey') ?? '');
    return account ? ok({ data: account.webhooks }) : messageError(404, MESSAGES.notFound);
  }
  if (method === 'GET' && path === '/__mock/holds') {
    const account = accounts.get(query.get('apiKey') ?? '');
    if (!account) return messageError(404, MESSAGES.notFound);
    return ok({ data: GATES.map((gate) => ({ gate: gate.name, hold: fmt(balanceOf(account.holds, gate.name), gate.decimals) })) });
  }
  let match = path.match(/^\/__mock\/invoices\/([^/]+)\/(payments|confirm|expire)$/);
  if (method === 'POST' && match) {
    const account = ownerOf(input.apiKey);
    const invoice = account?.invoices.get(match[1]!);
    if (!account || !invoice) return messageError(404, MESSAGES.notFound);
    if (match[2] === 'payments') {
      if (!invoice.gate) return dataError(400, 'The invoice currency is not selected.');
      const amount = parseAmount(input.amount);
      if (!amount || amount.lte(0)) return dataError(400, 'amount must be a positive decimal');
      assignInvoiceAddress(account, invoice);
      invoice.paid = invoice.paid.plus(amount);
      invoice.txids.push(typeof input.txid === 'string' ? input.txid : randomTxid(gateByName.get(invoice.gate)!));
      if (['expired', 'done', 'invalid', 'refunded'].includes(invoice.status)) {
        if (invoice.status === 'expired') setInvoiceStatus(account, invoice, 'invalid');
      } else settlePayment(account, invoice, input.confirmed === true);
    } else if (match[2] === 'confirm') {
      if (!['confirming', 'partially_paid', 'overpaid'].includes(invoice.status) || invoice.paid.lte(0))
        return dataError(400, 'nothing to confirm');
      settlePayment(account, invoice, true);
    } else {
      invoice.expiresAt = new Date(Date.now() - 1000);
      if (invoice.status === 'new') setInvoiceStatus(account, invoice, 'expired');
      else if (invoice.status === 'partially_paid')
        setInvoiceStatus(account, invoice, invoice.settings.autocomplete ? 'done' : 'expired');
      else if (invoice.status === 'overpaid')
        setInvoiceStatus(account, invoice, invoice.settings.autocompleteOverpaid ? 'done' : 'overpaid');
    }
    return ok({ data: renderInvoice(invoice) });
  }
  match = path.match(/^\/__mock\/addresses\/([^/]+)\/deposits$/);
  if (method === 'POST' && match) {
    const account = ownerOf(input.apiKey);
    const address = account?.addresses.get(match[1]!);
    if (!account || !address) return messageError(404, MESSAGES.notFound);
    const amount = parseAmount(input.amount);
    if (!amount || amount.lte(0)) return dataError(400, 'amount must be a positive decimal');
    const gate = gateByName.get(address.gate)!;
    const ticker = gate.ticker;
    const now = tick();
    const invoice: InvoiceRec = {
      id: ulid(),
      status: 'new',
      reference: address.reference,
      description: null,
      email: null,
      backUrl: null,
      successUrl: null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + INVOICE_TTL_MS),
      completedAt: null,
      createdBy: 'customer_deposit',
      currency: ticker,
      amount,
      gate: gate.name,
      addressId: address.id,
      address: address.address,
      memo: address.memo,
      txids: [typeof input.txid === 'string' ? input.txid : randomTxid(gate)],
      paid: amount,
      credited: false,
      customerId: address.customerId,
      settings: {
        serviceFeeType: 'included',
        conversionFeeType: account.profile.conversionFeeType,
        networkFeeType: account.profile.networkFeeType,
        autocomplete: true,
        autocompleteOverpaid: true,
        underpaid: 99,
        underpaidFixed: null,
        gates: [gate.name],
        notificationUrl: null,
      },
    };
    account.invoices.set(invoice.id, invoice);
    invoice.status = 'done';
    invoice.credited = true;
    invoice.completedAt = now;
    const credit = amount.minus(amount.mul(SERVICE_FEE_PERCENT).div(100)).toDecimalPlaces(gate.decimals, Decimal.ROUND_DOWN);
    if (address.customerId) {
      const customer = account.customers.get(address.customerId)!;
      addTo(customer.balances, gate.name, credit);
      customer.transactions.push({ id: ulid(), gate: gate.name, type: 'invoice', amount: credit, referenceType: 'invoice', referenceId: invoice.id, createdAt: now });
    } else addTo(account.balances, gate.name, credit);
    deliverWebhook(account, account.notificationUrl, 'new_deposit', { address: renderAddress(address), invoice: renderInvoice(invoice) });
    return ok({ data: renderInvoice(invoice) });
  }
  match = path.match(/^\/__mock\/payouts\/([^/]+)\/status$/);
  if (method === 'POST' && match) {
    const account = ownerOf(input.apiKey);
    const payout = account?.payouts.get(match[1]!);
    if (!account || !payout) return messageError(404, MESSAGES.notFound);
    const status = String(input.status);
    const transitions: Record<string, string[]> = {
      new: ['queue', 'pending', 'approved', 'rejected', 'error'],
      queue: ['pending', 'approved', 'rejected', 'error'],
      pending: ['approved', 'confirming', 'rejected', 'error'],
      approved: ['confirming', 'done', 'error'],
      confirming: ['done', 'error'],
    };
    if (!(transitions[payout.status] ?? []).includes(status)) return dataError(400, `transition ${payout.status} -> ${status} is not allowed`);
    payout.status = status;
    if (['confirming', 'done'].includes(status) && !payout.txid)
      payout.txid = typeof input.txid === 'string' ? input.txid : randomTxid(gateByName.get(payout.gate)!);
    if (status === 'done') releaseHold(account, payout, false);
    if (status === 'error' || status === 'rejected') releaseHold(account, payout, true);
    if (payout.massPayoutId) {
      const mass = account.massPayouts.get(payout.massPayoutId)!;
      const statuses = mass.payoutIds.map((id) => account.payouts.get(id)!.status);
      if (statuses.every((s) => s === 'done')) mass.status = 'done';
      else if (statuses.every((s) => ['done', 'error', 'rejected'].includes(s))) mass.status = 'error';
      else if (statuses.some((s) => s === 'confirming' || s === 'done')) mass.status = 'confirming';
    }
    deliverWebhook(account, payout.notificationUrl ?? account.notificationUrl, 'payout_status_changed', { payout: renderPayout(payout) });
    return ok({ data: renderPayout(payout) });
  }
  return null;
};

const clientIp = (req: http.IncomingMessage) => (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');

const safeEqualHex = (a: string, b: string) => {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
};

const handle = (req: http.IncomingMessage, rawBody: string): Reply => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${PORT}`}`);
  const method = (req.method ?? 'GET').toUpperCase();
  if (url.pathname.startsWith('/__mock/')) {
    let body: unknown = undefined;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      return dataError(400, MESSAGES.badRequest);
    }
    return control(method, url.pathname, url.searchParams, body) ?? messageError(404, MESSAGES.notFound);
  }
  if (!(req.headers.accept ?? '').includes('application/json')) return messageError(406, MESSAGES.jsonOnly);
  const handler = handlers.find((item) => item.method === method && item.pattern.test(url.pathname));
  if (!handler) {
    const pathExists = handlers.some((item) => item.pattern.test(url.pathname));
    return pathExists
      ? messageError(405, `The ${method} method is not supported for route ${url.pathname.slice(1)}.`)
      : messageError(404, `The route ${url.pathname.slice(1)} could not be found.`);
  }
  const rawTtl = url.searchParams.get('requestTtl');
  let ttl = DEFAULT_REQUEST_TTL;
  if (rawTtl !== null) {
    if (!/^\d+$/.test(rawTtl) || Number(rawTtl) < 5 || Number(rawTtl) > 120) {
      const v = new Validation();
      v.add('requestTtl', 'The request ttl field must be between 5 and 120.');
      return v.reply();
    }
    ttl = Number(rawTtl);
  }
  const timestamp = String(req.headers['x-timestamp'] ?? '');
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > ttl) return messageError(401, MESSAGES.timestamp);
  const account = accounts.get(String(req.headers['x-token'] ?? ''));
  if (!account) return messageError(401, MESSAGES.token);
  const expected = createHmac('sha256', account.secretKey).update(`${timestamp}${method}${url.toString()}${rawBody}`).digest('hex');
  if (!safeEqualHex(expected, String(req.headers['x-signature'] ?? ''))) return messageError(401, MESSAGES.signature);
  const now = Date.now();
  if (now - account.windowStart >= 60_000) {
    account.windowStart = now;
    account.windowCount = 0;
  }
  account.windowCount += 1;
  const remaining = Math.max(account.rateLimit - account.windowCount, 0);
  const rateHeaders = { 'x-ratelimit-limit': String(account.rateLimit), 'x-ratelimit-remaining': String(remaining) };
  if (account.windowCount > account.rateLimit) {
    const retryAfter = Math.max(1, Math.ceil((account.windowStart + 60_000 - now) / 1000));
    return { status: 429, body: { message: MESSAGES.tooManyRequests }, headers: { ...rateHeaders, 'retry-after': String(retryAfter) } };
  }
  let body: unknown = undefined;
  if (rawBody) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      return { ...dataError(400, MESSAGES.badRequest), headers: rateHeaders };
    }
  }
  const params: Record<string, string> = {};
  const values = url.pathname.match(handler.pattern)!;
  handler.keys.forEach((key, index) => (params[key] = decodeURIComponent(values[index + 1]!)));
  const reply = handler.handle({ account, query: url.searchParams, body, ip: clientIp(req), params });
  return { ...reply, headers: { ...rateHeaders, ...reply.headers } };
};

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk: Buffer) => chunks.push(chunk));
  req.on('end', () => {
    let reply: Reply;
    try {
      reply = handle(req, Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      console.error(error);
      reply = messageError(500, 'Server Error');
    }
    res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
    res.end(JSON.stringify(reply.body));
  });
});

server.listen(PORT, '127.0.0.1', () => console.log(`sheepy mock listening on http://127.0.0.1:${PORT}`));
