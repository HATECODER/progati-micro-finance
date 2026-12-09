import crypto from 'node:crypto';
import type express from 'express';
import type { AuthUser, Member, UserRole } from '../shared/types.ts';

// ---------- Runtime configuration (read lazily so tests can set env first) ----------
export const config = {
  get demoMode() {
    return process.env.DEMO_MODE === 'true';
  },
  get isProd() {
    return process.env.NODE_ENV === 'production';
  },
  /** Session idle timeout (ms). */
  sessionIdleMs: 2 * 60 * 60 * 1000,
  /** Session absolute lifetime (ms). */
  sessionMaxAgeMs: 12 * 60 * 60 * 1000,
  /** Max concurrent sessions per user; oldest is evicted. */
  maxSessionsPerUser: 5,
  /** Ledger entries may not be back-dated further than this many days. */
  ledgerBackdateDays: 90,
};

// ---------- Password hashing (scrypt, no extra dependency) ----------
const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string | undefined): boolean {
  // Always do the scrypt work so timing does not reveal whether the account exists.
  const [scheme, saltB64, hashB64] = (stored || 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$').split('$');
  const salt = Buffer.from(saltB64 || '', 'base64');
  const expected = Buffer.from(hashB64 || '', 'base64');
  const actual = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  if (!stored || scheme !== 'scrypt' || expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function newSessionToken(): string {
  return `prg_${crypto.randomBytes(32).toString('base64url')}`;
}

// ---------- Roles & permissions ----------
export const ROLE_PERMISSIONS = {
  'member:create': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER'],
  'member:update': ['ADMIN', 'BRANCH_MANAGER'],
  'member:viewPii': ['ADMIN', 'BRANCH_MANAGER'],
  'loan:disburse': ['ADMIN', 'BRANCH_MANAGER'],
  'loan:collect': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER'],
  'savings:deposit': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER', 'ACCOUNTANT'],
  'savings:withdraw': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  'ledger:entry': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  'samity:create': ['ADMIN', 'BRANCH_MANAGER'],
  'audit:view': ['ADMIN', 'BRANCH_MANAGER'],
  'reports:accounts': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  'product:manage': ['ADMIN'],
} as const satisfies Record<string, readonly UserRole[]>;

export type Permission = keyof typeof ROLE_PERMISSIONS;

export function can(user: AuthUser, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[permission] as readonly UserRole[]).includes(user.role);
}

export function requirePermission(permission: Permission) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!req.authUser || !can(req.authUser, permission)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

/**
 * Tenant + branch scope. ADMIN sees the whole organization; every other role
 * is limited to their own branch.
 */
export function inScope(user: AuthUser, record: { orgId: string; branchId?: string }): boolean {
  if (record.orgId !== user.orgId) return false;
  if (user.role === 'ADMIN') return true;
  return record.branchId === user.branchId;
}

// ---------- PII presentation ----------
export function maskTail(value: string, visible = 4): string {
  const digits = value.replace(/\s/g, '');
  if (digits.length <= visible) return '•'.repeat(digits.length);
  return `${'•'.repeat(digits.length - visible)}${digits.slice(-visible)}`;
}

export function presentMember(member: Member, user: AuthUser): Member {
  if (can(user, 'member:viewPii')) return { ...member };
  return { ...member, nid: maskTail(member.nid) };
}

// ---------- Dates ----------
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function clientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}
