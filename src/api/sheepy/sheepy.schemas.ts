import { z } from 'zod';

const Decimal = z.string().regex(/^-?\d+(\.\d+)?$/, 'decimal string');
const NonNegativeDecimal = z.string().regex(/^\d+(\.\d+)?$/, 'non-negative decimal string');
const Id = z.string().regex(/^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{26}$/, 'ULID');
const DateTime = z.iso.datetime({ offset: true });
const DateOnly = z.iso.date();

export const MoneySchema = z.object({ currency: z.string().min(1), value: NonNegativeDecimal }).strict();
const NullableMoneySchema = z.object({ currency: z.string().min(1).nullable(), value: NonNegativeDecimal.nullable() }).strict();

const AmountTripleSchema = z
  .object({ original: MoneySchema, payment: NullableMoneySchema, base: MoneySchema })
  .strict();

export const InvoiceStatusSchema = z.enum([
  'new',
  'partially_paid',
  'overpaid',
  'confirming',
  'expired',
  'invalid',
  'refunded',
  'refund_requested',
  'done',
  'error',
  'pending',
]);

export const FeeTypeSchema = z.enum(['on_top', 'included']);

export const InvoiceSettingsSchema = z
  .object({
    service_fee_type: FeeTypeSchema,
    service_fee_percent: z.number().min(0),
    conversion_fee_type: FeeTypeSchema,
    conversion_fee_percent: z.number().min(0),
    network_fee_type: FeeTypeSchema,
    taxes_type: z.enum(['exclusive', 'inclusive', 'exempt']),
    taxes_rate: z.number().min(0),
    conversion: z
      .object({ type: z.enum(['partial', 'full']), percent: z.number(), gate: z.string() })
      .strict()
      .nullable(),
    autocomplete: z.boolean(),
    autocomplete_overpaid: z.boolean(),
    underpaid: z.number().min(0).max(99),
    underpaid_fixed: z.number().min(0).nullable(),
    gates: z.array(z.string()),
    underpaid_disregard: z.number().nullable(),
  })
  .strict();

export const InvoiceSchema = z
  .object({
    id: Id,
    status: InvoiceStatusSchema,
    url: z.url(),
    reference: z.string().nullable(),
    description: z.string().nullable(),
    back_url: z.string().nullable(),
    success_url: z.string().nullable(),
    email: z.string().nullable(),
    created_at: DateTime,
    expires_at: DateTime,
    completed_at: DateTime.nullable(),
    expires_in: z.number().int(),
    created_by: z.enum(['admin', 'api', 'customer_deposit', 'order', 'payment_request']),
    amounts: z
      .object({
        invoice: AmountTripleSchema,
        requested: AmountTripleSchema,
        paid: AmountTripleSchema,
        price: AmountTripleSchema,
        taxes: AmountTripleSchema,
        final: AmountTripleSchema,
      })
      .strict(),
    invoice_currency: z.string().min(1),
    payment: z
      .object({
        gate: z.string().nullable(),
        address: z.string().nullable(),
        address_id: Id.nullable(),
        memo: z.string().nullable(),
        txid: z.array(z.string()),
        currency: z.string().nullable(),
        network: z.string().nullable(),
      })
      .strict(),
    fees: z.object({ network: NonNegativeDecimal, service: NonNegativeDecimal, total: NonNegativeDecimal }).strict(),
    rate: Decimal.nullable(),
    customer_id: Id.nullable(),
    settings: InvoiceSettingsSchema,
  })
  .strict();

export const NewInvoiceSchema = InvoiceSchema.extend({ status: z.literal('new') });

export const GateSchema = z
  .object({
    name: z.string().min(1),
    ticker: z.string().min(1),
    title: z.string().min(1),
    network: z.string().min(1),
    deposit_enabled: z.boolean(),
    withdrawal_enabled: z.boolean(),
    deposit_fee: NonNegativeDecimal,
    withdrawal_fee: NonNegativeDecimal,
    withdrawal_min: NonNegativeDecimal,
    withdrawal_max: NonNegativeDecimal,
    memo: z.string().nullable(),
    decimals: z.number().int().min(0).max(18),
    explorer_address_link: z.string().includes('%address%'),
    explorer_tx_link: z.string().includes('%hash%'),
  })
  .strict();

export const AddressSchema = z
  .object({
    id: Id,
    type: z.enum(['merchant_deposit', 'customer_deposit']),
    reference: z.string().nullable(),
    gate: z.string().min(1),
    gates: z.array(z.string()).nullable(),
    address: z.string().min(1),
    memo: z.string().nullable(),
    customer_id: Id.nullable(),
    created_at: DateTime,
    options: z.object({ bic: z.string(), company_name: z.string() }).strict().nullable(),
  })
  .strict();

export const PayoutStatusSchema = z.enum(['approved', 'confirming', 'done', 'error', 'new', 'pending', 'queue', 'rejected']);

export const PayoutSchema = z
  .object({
    id: Id,
    status: PayoutStatusSchema,
    currency: z.string().min(1),
    gate: z.string().min(1),
    amount: NonNegativeDecimal,
    address: z.string().min(1),
    memo: z.string().nullable(),
    self_transfer: z.boolean(),
    description: z.string().nullable(),
    created_at: DateTime,
    txid: z.string().nullable(),
    network_fee: NonNegativeDecimal,
    customer_id: Id.nullable(),
    settings: z.object({ notification_url: z.string().nullable() }).strict().nullable(),
    conversion_id: Id.nullable(),
  })
  .strict();

export const ValidateAddressSchema = z
  .object({
    gate: z.string(),
    address: z.string(),
    memo: z.string().nullable(),
    address_is_valid: z.boolean(),
    memo_is_valid: z.boolean(),
    errors: z.array(z.string()),
  })
  .strict();

export const MassPayoutStatusSchema = z.enum(['new', 'validated', 'not_valid', 'pending', 'queue', 'confirming', 'done', 'error']);

export const MassPayoutRowSchema = z
  .object({ gate: z.string(), amount: NonNegativeDecimal, address: z.string(), memo: z.string().nullable() })
  .strict();

export const MassPayoutSchema = z
  .object({
    id: Id,
    status: MassPayoutStatusSchema,
    errors: z.array(
      z
        .object({
          index: z.number().int().min(0),
          column: z.string(),
          value: z.string().nullable(),
          error: z.boolean(),
          row: z.record(z.string(), z.unknown()),
        })
        .strict(),
    ),
    data: z.array(MassPayoutRowSchema),
    payouts: z.array(
      z
        .object({
          id: Id,
          status: PayoutStatusSchema,
          amount: NonNegativeDecimal,
          address: z.string(),
          memo: z.string().nullable(),
          created_at: DateTime,
        })
        .strict(),
    ),
    created_at: DateTime,
  })
  .strict();

const OriginalBaseSchema = z.object({ original: MoneySchema, base: MoneySchema }).strict();

export const ConversionSchema = z
  .object({
    id: Id,
    created_at: DateTime,
    from: z.object({ gate: z.string(), amount: OriginalBaseSchema }).strict(),
    to: z.object({ gate: z.string(), amount: OriginalBaseSchema, net_amount: OriginalBaseSchema }).strict(),
    fee: z.object({ gate: z.string(), amount: OriginalBaseSchema }).strict(),
    description: z.string().nullable(),
    rate: Decimal,
    reference: z.object({ type: z.string(), id: Id }).strict().nullable(),
  })
  .strict();

const OriginalOnlySchema = z.object({ original: MoneySchema }).strict();

export const ConversionAmountsSchema = z
  .object({ from: OriginalOnlySchema, to: OriginalOnlySchema, fee: OriginalOnlySchema, max: OriginalOnlySchema, rate: Decimal })
  .strict();

export const CustomerSchema = z
  .object({
    id: Id,
    email: z.email(),
    name: z.string().nullable(),
    created_at: DateTime,
    total_balance: MoneySchema,
  })
  .strict();

export const CustomerFullSchema = CustomerSchema.extend({ balances: z.array(OriginalBaseSchema) }).strict();

export const TransactionTypeSchema = z.enum([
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
]);

export const TransactionSchema = z
  .object({
    id: Id,
    gate: z.string(),
    type: TransactionTypeSchema,
    amounts: z
      .object({
        original: z.object({ currency: z.string(), value: Decimal }).strict(),
        base: z.object({ currency: z.string(), value: z.number() }).strict(),
      })
      .strict(),
    reference: z.object({ type: z.string().nullable(), id: z.string().nullable() }).strict(),
    created_at: DateTime,
  })
  .strict();

export const WithdrawalSchema = z
  .object({
    id: Id,
    status: PayoutStatusSchema,
    created_at: DateTime,
    amount: NonNegativeDecimal,
    fees: z.object({ network: NonNegativeDecimal, service: NonNegativeDecimal, total: NonNegativeDecimal }).strict(),
    currency: z.string(),
    gate: z.string(),
    iban: z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/),
    bic: z.string().nullable(),
    account_name: z.string().nullable(),
    txid: z.string().nullable(),
  })
  .strict();

export const BalanceSchema = z.object({ gate: z.string().min(1), balance: NonNegativeDecimal }).strict();

export const RateSchema = z.object({ from: z.string(), to: z.string(), rate: NonNegativeDecimal }).strict();

const dataOf = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).strict();
const listOf = <T extends z.ZodType>(schema: T) => z.object({ data: z.array(schema) }).strict();

export const Responses = {
  addresses: listOf(AddressSchema),
  address: dataOf(AddressSchema),
  balances: listOf(BalanceSchema),
  conversion: dataOf(ConversionSchema),
  conversionAmounts: dataOf(ConversionAmountsSchema),
  customers: listOf(CustomerSchema),
  customer: dataOf(CustomerFullSchema),
  transactions: listOf(TransactionSchema),
  balanceChange: z.array(z.never()).length(0),
  gates: listOf(GateSchema),
  invoices: listOf(InvoiceSchema),
  invoice: dataOf(InvoiceSchema),
  newInvoice: dataOf(NewInvoiceSchema),
  payouts: listOf(PayoutSchema),
  payout: dataOf(PayoutSchema),
  validateAddress: dataOf(ValidateAddressSchema),
  massPayouts: listOf(MassPayoutSchema),
  massPayout: dataOf(MassPayoutSchema),
  withdrawals: listOf(WithdrawalSchema),
  withdrawal: dataOf(WithdrawalSchema),
  rate: dataOf(RateSchema),
} as const;

export type Invoice = z.infer<typeof InvoiceSchema>;
export type Payout = z.infer<typeof PayoutSchema>;
export type Gate = z.infer<typeof GateSchema>;
export type Customer = z.infer<typeof CustomerFullSchema>;

export type InvoiceCreateRequest = {
  amount: number | string;
  reference?: string | null;
  description?: string | null;
  email?: string | null;
  back_url?: string | null;
  success_url?: string | null;
  gate?: string | null;
  customer_id?: string | null;
  settings?: {
    currency?: string | null;
    service_fee?: 'on_top' | 'included' | null;
    conversion_fee?: 'on_top' | 'included' | null;
    network_fee?: 'on_top' | 'included' | null;
    notification_url?: string | null;
    autocomplete?: boolean | null;
    autocomplete_overpaid?: boolean | null;
    underpaid?: number | null;
    underpaid_fixed?: number | null;
    gates?: string[] | null;
  };
};

export type AddressCreateRequest = {
  gate: string;
  type: 'merchant_deposit' | 'customer_deposit';
  reference?: string;
  customer_id?: string | null;
};

export type PayoutCreateRequest = {
  gate: string;
  amount: number | string;
  address: string;
  memo: string | null;
  self_transfer?: boolean | null;
  description?: string | null;
  customer_id?: string | null;
  conversion_gates?: string[];
  pre_conversion_enabled?: boolean | null;
  settings?: { notification_url?: string | null };
};

export type MassPayoutCreateRequest = {
  data: Array<{ gate: string; amount: number | string; address: string; memo?: string | null }>;
};

export type ConvertRequest = { gate_from: string; gate_to: string; amount: number | string; comment?: string | null };

export type BalanceChangeRequest = { gate: string; amount: number | string; comment?: string | null };

export { DateOnly };
