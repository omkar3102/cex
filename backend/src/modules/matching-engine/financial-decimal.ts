import { Prisma } from "../../generated/prisma/client.js";

// A product of two NUMERIC(36,18) values can have up to 72 significant digits.
// Keep intermediate arithmetic local to matching and settlement, then round at asset precision.
export const FinancialDecimal = Prisma.Decimal.clone({ precision: 90 });

export function calculateQuoteQuantity(price: Prisma.Decimal, quantity: Prisma.Decimal, quoteDecimals: number) {
    return new FinancialDecimal(price).mul(quantity).toDecimalPlaces(quoteDecimals, FinancialDecimal.ROUND_DOWN);
}
