import express from 'express';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { auditLog, branches, organizations, samities, users } from '../db/schema.ts';
import { toAuthUser } from '../db/repo.ts';
import { ah, isUniqueViolation, makeId, scopeWhere } from '../db/util.ts';
import { addSession, revokeSession, revokeUserSessions } from '../middleware/auth.ts';
import { WindowCounter } from '../middleware/rateLimit.ts';
import { audit } from '../audit.ts';
import { clientIp, config, newSessionToken, passwordProblem, requirePermission, verifyPassword } from '../security.ts';
import { createBranch, needsSetup, runSetup, setupTokenMatches } from '../setup.ts';
import type { AuthUser, PublicConfig } from '../../shared/types.ts';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const branchSchema = z
  .object({
    name: text(2, 120),
    nameBn: text(2, 120),
    district: text(2, 60),
    openingCash: z.number().int().min(0).max(1_000_000_000),
  })
  .strict();
const setupSchema = z
  .object({
    setupCode: z.string().min(1).max(200),
    organization: z
      .object({
        name: text(2, 160),
        nameBn: text(2, 160),
        /** Prefix of member codes, e.g. PRG → PRG-1001. */
        shortCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2,6}$/, 'Short code: 2–6 letters, e.g. PRG'),
        registrationNo: text(2, 60),
        address: text(5, 300),
        phone: text(5, 40),
      })
      .strict(),
    branch: branchSchema,
    admin: z
      .object({
        name: text(2, 120),
        nameBn: text(2, 120),
        email: z.string().trim().toLowerCase().email().max(254),
        password: z.string().min(1).max(256),
      })
      .strict(),
  })
  .strict();

const orgSettingsSchema = z
  .object({
    managerApprovalLimit: z.number().int().min(0).max(100_000_000),
  })
  .strict();

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(256),
});

const createSamitySchema = z.object({
  branchId: z.string().min(1).max(64),
  name: z.string().trim().min(2).max(120),
  nameBn: z.string().trim().min(2).max(120),
  meetingDay: z.string().trim().min(2).max(60),
  fieldOfficerName: z.string().trim().min(2).max(80),
  village: z.string().trim().min(2).max(120),
});

async function sessionPayload(user: AuthUser) {
  const db = getDb();
  const [org] = await db.select().from(organizations).where(eq(organizations.id, user.orgId));
  const branchRows = await db
    .select()
    .from(branches)
    .where(user.role === 'ADMIN' ? eq(branches.orgId, user.orgId) : and(eq(branches.orgId, user.orgId), eq(branches.id, user.branchId)))
    .orderBy(asc(branches.code));
  const samityRows = await db.select().from(samities).where(scopeWhere(user, samities)).orderBy(asc(samities.code));
  return { user, org, branches: branchRows, samities: samityRows };
}

export function createPublicRouter(options: { loginRateLimit?: boolean } = {}) {
  const router = express.Router();
  const limitOn = options.loginRateLimit !== false;
  // 5 failed attempts per account+IP, 30 attempts per IP, per 15 minutes (per process).
  const failuresByAccount = new WindowCounter(5, 15 * 60_000);
  const attemptsByIp = new WindowCounter(30, 15 * 60_000);

  /**
   * What the server takes as the caller's address, to set TRUST_PROXY behind a hosting proxy:
   * `ip` must equal your own public address. Shows only the caller's own request data.
   */
  router.get('/client-ip', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ip: clientIp(req), forwardedFor: req.get('x-forwarded-for') ?? null, trustProxy: process.env.TRUST_PROXY ?? null });
  });

  router.get(
    '/config',
    ah(async (_req, res) => {
      const body: PublicConfig = { demoMode: config.demoMode, needsSetup: !config.demoMode && (await needsSetup(getDb())) };
      if (config.demoMode) {
        body.demoPassword = process.env.DEMO_PASSWORD ? undefined : 'progoti-demo-2026';
        const rows = await getDb()
          .select({ email: users.email, name: users.name, nameBn: users.nameBn, role: users.role, orgCode: organizations.code })
          .from(users)
          .innerJoin(organizations, eq(users.orgId, organizations.id))
          // Only seeded accounts still on the demo password: not staff created in the app, nor anyone who changed it.
          .where(and(eq(users.active, 1), eq(users.mustChangePassword, 0), isNull(users.passwordChangedAt)))
          .orderBy(asc(organizations.code), asc(users.id));
        body.demoAccounts = rows;
      }
      res.json(body);
    }),
  );

  /** First-time setup of a real installation. Works once, only while the database has no organization. */
  router.post(
    '/setup',
    ah(async (req, res) => {
      if (config.demoMode || !(await needsSetup(getDb()))) {
        res.status(409).json({ error: 'This system is already set up.' });
        return;
      }
      const ip = clientIp(req);
      if (limitOn && attemptsByIp.hit(ip)) {
        res.status(429).json({ error: 'Too many attempts. Try again later.' });
        return;
      }
      const parsed = setupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup', details: parsed.error.flatten() });
        return;
      }
      if (!setupTokenMatches(parsed.data.setupCode)) {
        res.status(403).json({ error: 'The setup code is wrong. It is printed in the server log when the server starts.' });
        return;
      }
      const { admin } = parsed.data;
      const weak = passwordProblem(admin.password, { email: admin.email, name: admin.name });
      if (weak) {
        res.status(400).json({ error: weak });
        return;
      }
      const done = await getDb().transaction((tx) => runSetup(tx, parsed.data));
      if (!done) {
        res.status(409).json({ error: 'This system is already set up.' });
        return;
      }
      await audit(req, 'org.setup', 'organization', done.org.id, { name: done.org.name, branch: done.branch.code, admin: done.admin.email }, { actor: toAuthUser(done.admin) });
      res.status(201).json({ ok: true, email: done.admin.email });
    }),
  );

  router.post(
    '/login',
    ah(async (req, res) => {
      const ip = clientIp(req);
      if (limitOn && attemptsByIp.hit(ip)) {
        res.status(429).json({ error: 'Too many sign-in attempts. Try again later.' });
        return;
      }
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      const { email, password } = parsed.data;
      const accountKey = `${ip}|${email}`;
      if (limitOn && failuresByAccount.hit(accountKey, true)) {
        res.status(429).json({ error: 'Too many failed sign-in attempts. Try again later.' });
        return;
      }

      const [row] = await getDb().select().from(users).where(eq(users.email, email));
      const ok = verifyPassword(password, row?.active ? (row.passwordHash ?? undefined) : undefined);
      if (!row || !ok) {
        if (limitOn) failuresByAccount.hit(accountKey);
        await audit(req, 'auth.login_failed', 'user', row?.id, { email }, { actor: row ? toAuthUser(row) : undefined });
        res.status(401).json({ error: 'Incorrect email or password.' });
        return;
      }

      failuresByAccount.reset(accountKey);
      const user = toAuthUser(row);
      const token = newSessionToken();
      await addSession(token, user.id, ip);
      await audit(req, 'auth.login', 'user', user.id, undefined, { actor: user });
      res.json({ token, ...(await sessionPayload(user)) });
    }),
  );

  return router;
}

export function createAuthAndOrgRouter() {
  const router = express.Router();

  router.get('/me', ah(async (req, res) => res.json(await sessionPayload(req.authUser!))));

  router.post(
    '/auth/logout',
    ah(async (req, res) => {
      if (req.authToken) await revokeSession(req.authToken);
      await audit(req, 'auth.logout', 'user', req.authUser!.id);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/auth/logout-all',
    ah(async (req, res) => {
      const revoked = await revokeUserSessions(req.authUser!.id);
      await audit(req, 'auth.logout_all', 'user', req.authUser!.id, { revoked });
      res.json({ ok: true, revoked });
    }),
  );

  router.get(
    '/org/samities',
    ah(async (req, res) => {
      res.json({ samities: await getDb().select().from(samities).where(scopeWhere(req.authUser!, samities)).orderBy(asc(samities.code)) });
    }),
  );

  router.post(
    '/org/samities',
    requirePermission('samity:create'),
    ah(async (req, res) => {
      const parsed = createSamitySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid samity data', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const [branch] = await db.select().from(branches).where(eq(branches.id, parsed.data.branchId));
      if (!branch || branch.orgId !== user.orgId || (user.role !== 'ADMIN' && branch.id !== user.branchId)) {
        res.status(400).json({ error: 'Invalid branch for this organization' });
        return;
      }
      const samity = await db.transaction(async (tx) => {
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(samities).where(eq(samities.orgId, user.orgId));
        const [row] = await tx
          .insert(samities)
          .values({ id: makeId('sam'), orgId: user.orgId, code: `SM-${100 + Number(n) + 1}`, ...parsed.data })
          .returning();
        await audit(req, 'samity.create', 'samity', row.id, { code: row.code }, { ex: tx });
        return row;
      });
      res.status(201).json({ samity });
    }),
  );

  /** Add a branch (admin). Opening cash is posted as cash in hand against the capital fund. */
  router.post(
    '/org/branches',
    requirePermission('org:settings'),
    ah(async (req, res) => {
      const parsed = branchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid branch', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      try {
        const branch = await getDb().transaction(async (tx) => {
          const row = await createBranch(tx, user.orgId, parsed.data, user.id);
          await audit(req, 'branch.create', 'branch', row.id, { code: row.code, name: row.name, openingCash: parsed.data.openingCash }, { ex: tx });
          return row;
        });
        res.status(201).json({ branch });
      } catch (err) {
        if (isUniqueViolation(err)) return void res.status(409).json({ error: 'A branch was just added; try again.' });
        throw err;
      }
    }),
  );

  /** Open or close entry from paper records (existing members' savings, running loans) for one branch (admin). */
  router.patch(
    '/org/branches/:id/paper-entry',
    requirePermission('org:settings'),
    ah(async (req, res) => {
      const parsed = z.object({ open: z.boolean() }).strict().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Send { open: true | false }' });
        return;
      }
      const user = req.authUser!;
      const open = parsed.data.open ? 1 : 0;
      const branch = await getDb().transaction(async (tx) => {
        const [row] = await tx
          .update(branches)
          .set({ paperEntryOpen: open })
          .where(and(eq(branches.id, req.params.id), eq(branches.orgId, user.orgId)))
          .returning();
        if (row) await audit(req, open ? 'branch.paper_entry_open' : 'branch.paper_entry_close', 'branch', row.id, { code: row.code }, { ex: tx });
        return row;
      });
      if (!branch) {
        res.status(404).json({ error: 'Branch not found' });
        return;
      }
      res.json({ branch });
    }),
  );

  /** Organization settings an admin may change. Every change is audited with the old and new value. */
  router.patch(
    '/org/settings',
    requirePermission('org:settings'),
    ah(async (req, res) => {
      const parsed = orgSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const org = await getDb().transaction(async (tx) => {
        const [before] = await tx.select().from(organizations).where(eq(organizations.id, user.orgId)).for('update');
        const [row] = await tx.update(organizations).set(parsed.data).where(eq(organizations.id, user.orgId)).returning();
        await audit(req, 'org.settings', 'organization', user.orgId, { managerApprovalLimit: { from: before.managerApprovalLimit, to: row.managerApprovalLimit } }, { ex: tx });
        return row;
      });
      res.json({ org });
    }),
  );

  router.get(
    '/audit',
    requirePermission('audit:view'),
    ah(async (req, res) => {
      const user = req.authUser!;
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
      const entries = await getDb()
        .select()
        .from(auditLog)
        .where(eq(auditLog.orgId, user.orgId))
        .orderBy(desc(auditLog.seq))
        .limit(limit);
      res.json({ entries: entries.map(({ seq: _s, ...e }) => e) });
    }),
  );

  return router;
}
