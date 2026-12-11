import { and, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { Executor } from './client.ts';
import { loans, members, users } from './schema.ts';
import type { AuthUser, Loan, Member, StaffUser } from '../../shared/types.ts';

type MemberRow = typeof members.$inferSelect;
type LoanRow = typeof loans.$inferSelect;
type UserRow = typeof users.$inferSelect;

export function toAuthUser(u: UserRow): AuthUser {
  return {
    id: u.id,
    orgId: u.orgId,
    branchId: u.branchId,
    name: u.name,
    nameBn: u.nameBn,
    email: u.email,
    role: u.role,
    mustChangePassword: u.mustChangePassword === 1,
  };
}

export function toStaffUser(u: UserRow, manageable: boolean): StaffUser {
  return {
    id: u.id,
    branchId: u.branchId,
    name: u.name,
    nameBn: u.nameBn,
    email: u.email,
    role: u.role,
    active: u.active === 1,
    mustChangePassword: u.mustChangePassword === 1,
    passwordChangedAt: u.passwordChangedAt ? u.passwordChangedAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
    manageable,
  };
}

/** Loans still being repaid: neither completed nor cancelled. */
export const openLoan = () => inArray(loans.status, ['ACTIVE', 'OVERDUE']);
/** Every real loan, i.e. all but those whose disbursement was reversed. */
export const notCancelled = () => ne(loans.status, 'CANCELLED');

export function toLoan(l: LoanRow): Loan {
  const { createdSeq: _s, principalPaid: _p, serviceChargePaid: _c, interestMethod: _m, ...rest } = l;
  return { ...rest, opening: l.opening === 1, outstandingAmount: l.status === 'CANCELLED' ? 0 : l.totalPayable - l.paidAmount };
}

/** Attach each member's active-loan count and outstanding balance (computed, never stored). */
export async function withLoanStats(ex: Executor, rows: MemberRow[]): Promise<Member[]> {
  if (rows.length === 0) return [];
  const stats = await ex
    .select({
      memberId: loans.memberId,
      activeLoanCount: sql<number>`count(*)::int`,
      totalOutstanding: sql<number>`coalesce(sum(${loans.totalPayable} - ${loans.paidAmount}), 0)::int`,
    })
    .from(loans)
    .where(and(inArray(loans.memberId, rows.map((m) => m.id)), openLoan()))
    .groupBy(loans.memberId);
  const byId = new Map(stats.map((s) => [s.memberId, s]));
  return rows.map(({ createdSeq: _s, ...m }) => ({
    ...m,
    activeLoanCount: Number(byId.get(m.id)?.activeLoanCount ?? 0),
    totalOutstanding: Number(byId.get(m.id)?.totalOutstanding ?? 0),
  }));
}

export async function findMembers(ex: Executor, where: SQL | undefined): Promise<Member[]> {
  const rows = await ex.select().from(members).where(where).orderBy(desc(members.createdSeq));
  return withLoanStats(ex, rows);
}

export async function findMember(ex: Executor, id: string): Promise<Member | null> {
  const [row] = await ex.select().from(members).where(eq(members.id, id));
  return row ? (await withLoanStats(ex, [row]))[0] : null;
}
