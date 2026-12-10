import { and, asc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import type { Executor } from '../db/client.ts';
import { getDb } from '../db/client.ts';
import { loanInstallments, loans, members, organizations, smsOutbox } from '../db/schema.ts';
import { makeId } from '../db/util.ts';
import { addDays } from '../finance.ts';
import { log } from '../logger.ts';
import { todayIso } from '../security.ts';
import { openLoan } from '../db/repo.ts';

// ---------- Phone numbers ----------

/** Normalise a Bangladeshi mobile number to 8801XXXXXXXXX, or null if it is not one. */
export function normalizeBdMobile(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('880')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return /^1[3-9]\d{8}$/.test(d) ? `880${d}` : null;
}

// ---------- Templates (Bangla; GSM-unicode, keep short) ----------

const tk = (n: number) => `${new Intl.NumberFormat('en-IN').format(n)} টাকা`;

export const smsTemplates = {
  collection: (p: { org: string; amount: number; receiptNo: string; outstanding: number }) =>
    `${p.org}: কিস্তি ${tk(p.amount)} জমা হয়েছে। রশিদ ${p.receiptNo}। অবশিষ্ট ঋণ ${tk(p.outstanding)}। ধন্যবাদ।`,
  savings: (p: { org: string; type: 'DEPOSIT' | 'WITHDRAWAL'; amount: number; receiptNo: string; balance: number }) =>
    `${p.org}: সঞ্চয় ${p.type === 'DEPOSIT' ? 'জমা' : 'উত্তোলন'} ${tk(p.amount)}। রশিদ ${p.receiptNo}। বর্তমান সঞ্চয় ${tk(p.balance)}।`,
  reversal: (p: { org: string; amount: number; receiptNo: string; reversalNo: string }) =>
    `${p.org}: আপনার ${tk(p.amount)} লেনদেন (রশিদ ${p.receiptNo}) বাতিল করা হয়েছে (${p.reversalNo})। প্রশ্ন থাকলে শাখায় যোগাযোগ করুন।`,
  loanCancelled: (p: { org: string; amount: number; loanCode: string; reversalNo: string }) =>
    `${p.org}: আপনার ${tk(p.amount)} ঋণ (${p.loanCode}) বাতিল করা হয়েছে (${p.reversalNo})। এই ঋণের কোনো কিস্তি দিতে হবে না। প্রশ্ন থাকলে শাখায় যোগাযোগ করুন।`,
  reminder: (p: { org: string; amount: number; dueDate: string; loanCode: string }) =>
    `${p.org}: আগামীকাল (${p.dueDate}) ঋণ ${p.loanCode}-এর কিস্তি ${tk(p.amount)} পরিশোধের তারিখ।`,
  overdue: (p: { org: string; amount: number; loanCode: string }) =>
    `${p.org}: ঋণ ${p.loanCode}-এর ${tk(p.amount)} কিস্তি বকেয়া আছে। অনুগ্রহ করে দ্রুত পরিশোধ করুন।`,
};

// ---------- Outbox ----------

export interface EnqueueInput {
  orgId: string;
  memberId?: string;
  phone: string;
  kind: 'RECEIPT' | 'REMINDER' | 'OVERDUE';
  body: string;
  dedupeKey?: string;
}

/**
 * Queue an SMS. Call inside the business transaction (outbox pattern) so a message exists
 * if and only if the payment committed. Invalid numbers are recorded as SKIPPED.
 * Returns false when the dedupe key already exists (nothing queued).
 */
export async function enqueueSms(ex: Executor, input: EnqueueInput): Promise<boolean> {
  const phone = normalizeBdMobile(input.phone);
  const inserted = await ex
    .insert(smsOutbox)
    .values({
      id: makeId('sms'),
      orgId: input.orgId,
      memberId: input.memberId,
      phone: phone ?? input.phone,
      kind: input.kind,
      body: input.body,
      dedupeKey: input.dedupeKey,
      status: phone ? 'PENDING' : 'SKIPPED',
      lastError: phone ? null : 'invalid mobile number',
    })
    .onConflictDoNothing()
    .returning({ id: smsOutbox.id });
  return inserted.length > 0;
}

/** Queue an SMS to a member if they have opted in. */
/** Returns true if a message was queued (false when opted out, unknown, or already queued). */
export async function notifyMember(ex: Executor, memberId: string, kind: EnqueueInput['kind'], build: (orgName: string) => string, dedupeKey?: string): Promise<boolean> {
  const [m] = await ex
    .select({ phone: members.phone, smsOptIn: members.smsOptIn, orgId: members.orgId, orgName: organizations.nameBn })
    .from(members)
    .innerJoin(organizations, eq(members.orgId, organizations.id))
    .where(eq(members.id, memberId));
  if (!m || !m.smsOptIn) return false;
  return enqueueSms(ex, { orgId: m.orgId, memberId, phone: m.phone, kind, body: build(m.orgName), dedupeKey });
}

// ---------- Providers ----------

export interface SmsProvider {
  name: string;
  send(to: string, body: string): Promise<{ ok: boolean; ref?: string; error?: string }>;
}

const consoleProvider: SmsProvider = {
  name: 'console',
  async send(to, body) {
    log.info('sms.console', { to: `${to.slice(0, 5)}•••${to.slice(-3)}`, chars: body.length });
    return { ok: true, ref: `console-${Date.now()}` };
  },
};

/**
 * Generic HTTP gateway adapter — most Bangladeshi SMS gateways accept a simple HTTP call.
 * SMS_HTTP_URL / SMS_HTTP_BODY may contain {to} and {message} placeholders (URL-encoded in the
 * URL, JSON-escaped in the body). SMS_HTTP_HEADERS is a JSON object (e.g. an API key header).
 */
function httpProvider(): SmsProvider {
  const url = process.env.SMS_HTTP_URL;
  if (!url) throw new Error('SMS_PROVIDER=http requires SMS_HTTP_URL');
  const method = (process.env.SMS_HTTP_METHOD || 'GET').toUpperCase();
  const bodyTpl = process.env.SMS_HTTP_BODY;
  const headers: Record<string, string> = process.env.SMS_HTTP_HEADERS ? JSON.parse(process.env.SMS_HTTP_HEADERS) : {};
  return {
    name: 'http',
    async send(to, message) {
      const fill = (tpl: string, enc: (s: string) => string) => tpl.replaceAll('{to}', enc(to)).replaceAll('{message}', enc(message));
      const res = await fetch(fill(url, encodeURIComponent), {
        method,
        headers: bodyTpl ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: method === 'GET' || !bodyTpl ? undefined : fill(bodyTpl, (s) => JSON.stringify(s).slice(1, -1)),
        signal: AbortSignal.timeout(10_000),
      });
      const text = (await res.text()).slice(0, 200);
      return res.ok ? { ok: true, ref: text } : { ok: false, error: `HTTP ${res.status}: ${text}` };
    },
  };
}

export function getSmsProvider(): SmsProvider | null {
  const name = process.env.SMS_PROVIDER || (process.env.NODE_ENV === 'production' ? 'none' : 'console');
  if (name === 'none') return null;
  if (name === 'console') return consoleProvider;
  if (name === 'http') return httpProvider();
  throw new Error(`Unknown SMS_PROVIDER "${name}"`);
}

const MAX_ATTEMPTS = 5;

/**
 * Send queued messages. Rows are claimed (status SENDING) in a short transaction using
 * SKIP LOCKED, sent outside any transaction, then finalised — so slow gateways never hold
 * database locks and several instances never send the same message. Rows stuck in SENDING
 * (e.g. after a crash) are retried after 5 minutes.
 */
export async function processSmsOutbox(provider = getSmsProvider(), batch = 50): Promise<{ sent: number; failed: number; skipped: number }> {
  const db = getDb();
  const stats = { sent: 0, failed: 0, skipped: 0 };
  await db
    .update(smsOutbox)
    .set({ status: 'PENDING' })
    .where(and(eq(smsOutbox.status, 'SENDING'), lt(smsOutbox.claimedAt, new Date(Date.now() - 5 * 60_000).toISOString())));

  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(smsOutbox)
      .where(and(eq(smsOutbox.status, 'PENDING'), lt(smsOutbox.attempts, MAX_ATTEMPTS)))
      .orderBy(asc(smsOutbox.seq))
      .limit(batch)
      .for('update', { skipLocked: true });
    if (rows.length) {
      await tx
        .update(smsOutbox)
        .set({ status: 'SENDING', claimedAt: sql`now()`, attempts: sql`${smsOutbox.attempts} + 1` })
        .where(inArray(smsOutbox.id, rows.map((r) => r.id)));
    }
    return rows;
  });

  for (const row of claimed) {
    if (!provider) {
      await db.update(smsOutbox).set({ status: 'SKIPPED', lastError: 'SMS provider disabled' }).where(eq(smsOutbox.id, row.id));
      stats.skipped++;
      continue;
    }
    const result = await provider.send(row.phone, row.body).catch((e) => ({ ok: false as const, error: String(e), ref: undefined }));
    const attempts = row.attempts + 1;
    if (result.ok) {
      await db.update(smsOutbox).set({ status: 'SENT', providerRef: result.ref?.slice(0, 200) ?? null, sentAt: sql`now()`, lastError: null }).where(eq(smsOutbox.id, row.id));
      stats.sent++;
    } else {
      await db
        .update(smsOutbox)
        .set({ status: attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING', lastError: result.error?.slice(0, 500) ?? 'unknown error' })
        .where(eq(smsOutbox.id, row.id));
      stats.failed++;
    }
  }
  return stats;
}

/**
 * Queue due-tomorrow reminders and just-missed overdue notices. Idempotent per loan and due
 * date via dedupe keys, so it can run hourly.
 */
export async function queueRepaymentReminders(today = todayIso()): Promise<number> {
  const db = getDb();
  const tomorrow = addDays(today, 1);
  const yesterday = addDays(today, -1);
  let queued = 0;

  const due = await db
    .select({
      loanId: loans.id, loanCode: loans.loanCode, memberId: loans.memberId, dueDate: loanInstallments.dueDate,
      owed: sql<number>`(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid})::int`,
    })
    .from(loanInstallments)
    .innerJoin(loans, eq(loanInstallments.loanId, loans.id))
    .where(
      and(
        eq(loanInstallments.dueDate, tomorrow),
        openLoan(),
        sql`${loanInstallments.principalPaid} + ${loanInstallments.serviceChargePaid} < ${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue}`,
      ),
    );
  for (const d of due) {
    if (await notifyMember(db, d.memberId, 'REMINDER', (org) => smsTemplates.reminder({ org, amount: Number(d.owed), dueDate: d.dueDate, loanCode: d.loanCode }), `reminder:${d.loanId}:${d.dueDate}`)) queued++;
  }

  const missed = await db
    .select({ loanId: loans.id, loanCode: loans.loanCode, memberId: loans.memberId, nextDueDate: loans.nextDueDate })
    .from(loans)
    .where(and(eq(loans.nextDueDate, yesterday), inArray(loans.status, ['OVERDUE', 'ACTIVE'])));
  for (const l of missed) {
    const [arr] = await db
      .select({ v: sql<number>`coalesce(sum(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid}), 0)::int` })
      .from(loanInstallments)
      .where(and(eq(loanInstallments.loanId, l.loanId), lt(loanInstallments.dueDate, today)));
    if (Number(arr.v) <= 0) continue;
    if (await notifyMember(db, l.memberId, 'OVERDUE', (org) => smsTemplates.overdue({ org, amount: Number(arr.v), loanCode: l.loanCode }), `overdue:${l.loanId}:${l.nextDueDate}`)) queued++;
  }
  return queued;
}
