import { Decimal } from 'decimal.js';

Decimal.set({ precision: 40, toExpNeg: -40, toExpPos: 40 });

export const dec = (value: Decimal.Value) => new Decimal(value);

export const sumOf = (values: Decimal.Value[]) => values.reduce<Decimal>((acc, value) => acc.plus(value), new Decimal(0));

export const decimalsOf = (value: string) => (value.includes('.') ? value.split('.')[1]!.length : 0);

export { Decimal };
