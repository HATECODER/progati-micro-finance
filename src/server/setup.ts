import crypto from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Executor, Tx } from './db/client.ts';
import { branches, organizations, users } from './db/schema.ts';
import { makeId } from './db/util.ts';
import { createChartOfAccounts, postJournal } from './accounting.ts';
import { hashPassword, todayIso } from './security.ts';
import { log } from './logger.ts';

/**
 * First-time setup of a real installation (outside demo mode): the organization, its first branch and the
 * first admin. Until it is done the system has no users at all. The setup form must quote a one-time code:
 * SETUP_TOKEN if set, otherwise one generated at startup and printed in the server log, so that a stranger
 * who reaches a fresh server cannot claim it.
 */
let generatedToken: string | null = null;

export function setupToken(): string {
  if (process.env.SETUP_TOKEN) return process.env.SETUP_TOKEN;
  generatedToken ??= crypto.randomBytes(9).toString('base64url');
  return generatedToken;
}

export function setupTokenMatches(given: string): boolean {
  const expected = Buffer.from(setupToken());
  const actual = Buffer.from(given);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export async function needsSetup(ex: Executor): Promise<boolean> {
  const [{ n }] = await ex.select({ n: sql<number>`count(*)::int` }).from(organizations);
  return Number(n) === 0;
}

/** Called at startup when the database is empty and demo mode is off. */
export function announceSetup(): void {
  log.warn('setup.required', {
    hint: 'Open the app in a browser to set up your organization.',
    ...(process.env.SETUP_TOKEN ? { setupCode: 'the SETUP_TOKEN value' } : { setupCode: setupToken() }),
  });
  if (!process.env.SETUP_TOKEN) {
    // Also on the console in plain text, where the person starting the server will see it.
    console.log(`\n  Progoti first-time setup: open the app and enter this setup code: ${setupToken()}\n`);
  }
}

export interface BranchInput {
  name: string;
  nameBn: string;
  district: string;
  /** Cash in hand when the branch starts using Progoti. */
  openingCash: number;
}

/**
 * Add a branch with the next code (BR-01, BR-02...). Its opening cash is posted as cash in hand against the
 * capital fund, so the first day close counts against the right figure.
 */
export async function createBranch(tx: Tx, orgId: string, input: BranchInput, createdBy: string) {
  const existing = await tx.select({ code: branches.code }).from(branches).where(eq(branches.orgId, orgId)).orderBy(asc(branches.code));
  const used = new Set(existing.map((b) => b.code));
  let n = existing.length + 1;
  while (used.has(`BR-${String(n).padStart(2, '0')}`)) n++;
  const code = `BR-${String(n).padStart(2, '0')}`;
  const [row] = await tx
    .insert(branches)
    .values({ id: makeId('br'), orgId, name: input.name, nameBn: input.nameBn, code, district: input.district })
    .returning();
  if (input.openingCash > 0) {
    await postJournal(tx, {
      orgId, branchId: row.id, entryDate: todayIso(), referenceNo: `OPEN-${code}`, description: 'প্রারম্ভিক নগদ (Opening cash)',
      sourceType: 'opening', createdBy, lines: [{ code: '1010', debit: input.openingCash }, { code: '3100', credit: input.openingCash }],
    });
  }
  return row;
}

export interface SetupInput {
  organization: { name: string; nameBn: string; shortCode: string; registrationNo: string; address: string; phone: string };
  branch: BranchInput;
  admin: { name: string; nameBn: string; email: string; password: string };
}

/** Create the organization, its chart of accounts, the first branch and the first admin, in one transaction. */
export async function runSetup(tx: Tx, input: SetupInput) {
  // Serialise concurrent setups: the second waits, then finds an organization and stops.
  await tx.execute(sql`lock table ${organizations} in share row exclusive mode`);
  if (!(await needsSetup(tx))) return null;
  const orgId = makeId('org');
  const [org] = await tx
    .insert(organizations)
    .values({
      id: orgId, name: input.organization.name, nameBn: input.organization.nameBn, code: `${input.organization.shortCode}-01`,
      registrationNo: input.organization.registrationNo, address: input.organization.address, phone: input.organization.phone,
      defaultInterestRate: 12,
    })
    .returning();
  await createChartOfAccounts(tx, orgId);
  const adminId = makeId('usr');
  const branch = await createBranch(tx, orgId, input.branch, adminId);
  const [admin] = await tx
    .insert(users)
    .values({
      id: adminId, orgId, branchId: branch.id, name: input.admin.name, nameBn: input.admin.nameBn, email: input.admin.email, role: 'ADMIN',
      passwordHash: hashPassword(input.admin.password), mustChangePassword: 0, passwordChangedAt: new Date(),
    })
    .returning();
  return { org, branch, admin };
}
