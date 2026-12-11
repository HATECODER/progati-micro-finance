import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from '../db/client.ts';
import { loanProducts } from '../db/schema.ts';
import { HttpError } from '../db/util.ts';
import { addIntervals } from '../finance.ts';
import { todayIso } from '../security.ts';
import { buildSchedule } from './schedule.ts';
import type { AuthUser } from '../../shared/types.ts';

/** Commonly cited MRA ceiling on the effective (declining-balance) annual rate. Verify against the current circular. */
export const EFFECTIVE_RATE_WARNING = 24;

export const loanTermsSchema = z.object({
  /** Use a configured product, or give the terms explicitly. */
  productId: z.string().min(1).max(64).optional(),
  productName: z.string().trim().min(2).max(120).optional(),
  interestMethod: z.enum(['FLAT', 'DECLINING']).optional(),
  interestRate: z.number().min(0).max(60).optional(),
  frequency: z.enum(['WEEKLY', 'MONTHLY']).optional(),
  principalAmount: z.number().int().min(1000).max(5000000),
  installmentCount: z.number().int().min(1).max(120),
});

export type LoanTermsInput = z.infer<typeof loanTermsSchema>;

/**
 * Resolve product or explicit terms into a concrete schedule (throws HttpError on invalid terms).
 * The first installment falls one interval after `startDate` (the disbursement date; default today).
 */
export async function resolveTerms(ex: Executor, user: AuthUser, t: LoanTermsInput, startDate = todayIso()) {
  let method: 'FLAT' | 'DECLINING';
  let rate: number;
  let frequency: 'WEEKLY' | 'MONTHLY';
  let productName: string;
  let productId: string | undefined;
  if (t.productId) {
    const [p] = await ex.select().from(loanProducts).where(and(eq(loanProducts.id, t.productId), eq(loanProducts.orgId, user.orgId), eq(loanProducts.active, 1)));
    if (!p) throw new HttpError(400, 'Loan product not found');
    if (t.principalAmount < p.minAmount || t.principalAmount > p.maxAmount) {
      throw new HttpError(400, `Amount must be between ${p.minAmount} and ${p.maxAmount} for ${p.name}.`);
    }
    if (t.installmentCount > p.maxInstallments) throw new HttpError(400, `${p.name} allows at most ${p.maxInstallments} installments.`);
    ({ interestMethod: method, interestRate: rate, frequency } = p);
    productName = p.nameBn;
    productId = p.id;
  } else {
    if (t.interestRate === undefined || !t.frequency || !t.productName) {
      throw new HttpError(400, 'Choose a loan product, or give productName, interestRate and frequency.');
    }
    method = t.interestMethod ?? 'FLAT';
    rate = t.interestRate;
    frequency = t.frequency;
    productName = t.productName;
  }
  const built = buildSchedule({ method, principal: t.principalAmount, rate, count: t.installmentCount, frequency, firstDueDate: addIntervals(startDate, frequency) });
  const warnings: string[] = [];
  if (built.effectiveRate > EFFECTIVE_RATE_WARNING) {
    warnings.push(`Effective annual rate ${built.effectiveRate}% is above ${EFFECTIVE_RATE_WARNING}% (the commonly cited MRA ceiling on a declining-balance basis — verify).`);
  }
  return { method, rate, frequency, productName, productId, ...built, warnings };
}
