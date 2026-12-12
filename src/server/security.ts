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

// ---------- Password policy ----------
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Common passwords and app-specific guesses. Lower-cased; compared after trimming. */
const COMMON_PASSWORDS = new Set([
  '1234567890', '12345678910', '0123456789', '1111111111', '0000000000', 'qwertyuiop', 'asdfghjkl;',
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd123', 'p@ssw0rd123',
  'iloveyou123', 'welcome123', 'welcome1234', 'admin12345', 'admin@1234', 'administrator', 'letmein123',
  'qwerty1234', 'qwerty12345', 'abc1234567', 'abcd123456', 'bangladesh', 'bangladesh1', 'bangladesh123',
  'dhaka12345', 'progoti123', 'progoti1234', 'progoti2026', 'progoti-demo-2026', 'microfinance', 'changeme123',
]);

/** Returns an error message, or null when the password is acceptable. */
export function passwordProblem(password: string, context: { email?: string; name?: string } = {}): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  const lower = password.trim().toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'This password is too common. Choose another.';
  if (/^(.)\1+$/.test(lower)) return 'Password cannot be one repeated character.';
  const localPart = context.email?.split('@')[0]?.toLowerCase();
  if (localPart && localPart.length >= 3 && lower.includes(localPart)) return 'Password cannot contain your email name.';
  if (context.email && lower === context.email.toLowerCase()) return 'Password cannot be your email address.';
  return null;
}

/** A random temporary password: 4 groups of 4 from an alphabet without look-alikes (0/O, 1/l/I). ~80 bits. */
export function newTemporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const chars: string[] = [];
  while (chars.length < 16) {
    // Rejection sampling keeps the distribution uniform.
    const b = crypto.randomBytes(1)[0];
    if (b < 256 - (256 % alphabet.length)) chars.push(alphabet[b % alphabet.length]);
  }
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

// ---------- Staff management rules ----------
/** Roles a manager may assign. Only an ADMIN can create or edit ADMIN / BRANCH_MANAGER accounts. */
const MANAGER_ASSIGNABLE_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['FIELD_OFFICER', 'ACCOUNTANT']);

export function canAssignRole(actor: AuthUser, role: UserRole): boolean {
  if (actor.role === 'ADMIN') return true;
  if (actor.role === 'BRANCH_MANAGER') return MANAGER_ASSIGNABLE_ROLES.has(role);
  return false;
}

/** May `actor` manage the account `target` at all (view details, edit, reset password)? */
export function canManageUser(actor: AuthUser, target: { orgId: string; branchId: string; role: UserRole }): boolean {
  if (target.orgId !== actor.orgId) return false;
  if (actor.role === 'ADMIN') return true;
  if (actor.role === 'BRANCH_MANAGER') return target.branchId === actor.branchId && MANAGER_ASSIGNABLE_ROLES.has(target.role);
  return false;
}

export function newSessionToken(): string {
  return `prg_${crypto.randomBytes(32).toString('base64url')}`;
}

// ---------- Roles & permissions ----------
export const ROLE_PERMISSIONS = {
  'member:create': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER'],
  'member:update': ['ADMIN', 'BRANCH_MANAGER'],
  'member:viewPii': ['ADMIN', 'BRANCH_MANAGER'],
  'loan:apply': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER'],
  'loan:approve': ['ADMIN', 'BRANCH_MANAGER'],
  'loan:disburse': ['ADMIN', 'BRANCH_MANAGER'],
  'loan:collect': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER'],
  /** Enter balances brought over from paper records: a member's savings and running loans (no cash moves). */
  'opening:enter': ['ADMIN', 'BRANCH_MANAGER'],
  'savings:deposit': ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER', 'ACCOUNTANT'],
  'savings:withdraw': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  'ledger:entry': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  /** Reverse a posted collection, savings transaction or ledger entry (never one's own). */
  'txn:reverse': ['ADMIN', 'BRANCH_MANAGER'],
  /** Count the cash and close a branch's day (own branch for managers). */
  'period:closeDay': ['ADMIN', 'BRANCH_MANAGER'],
  /** Reopen the latest day close of a branch. */
  'period:reopenDay': ['ADMIN'],
  /** Close a month for the whole organization (final). */
  'period:closeMonth': ['ADMIN'],
  /** Close a fiscal year: carry income and expenses into Accumulated Surplus (final). */
  'period:closeYear': ['ADMIN'],
  'samity:create': ['ADMIN', 'BRANCH_MANAGER'],
  'audit:view': ['ADMIN', 'BRANCH_MANAGER'],
  'reports:accounts': ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'],
  'product:manage': ['ADMIN'],
  /** Change organization settings such as the manager approval limit. */
  'org:settings': ['ADMIN'],
  'user:manage': ['ADMIN', 'BRANCH_MANAGER'],
  /** Read and triage the feedback staff send from the app. */
  'feedback:review': ['ADMIN'],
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
/**
 * The business date (YYYY-MM-DD) in the organization's timezone, not UTC. Bangladesh is UTC+6: with UTC,
 * anything posted between midnight and 6 am would land on the previous day, which may already be closed.
 */
export function todayIso(now: Date = new Date()): string {
  const tz = process.env.BUSINESS_TIMEZONE || 'Asia/Dhaka';
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function clientIp(req: express.Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}
