# PROGOTI — Security Audit & Hardening Report

**Date:** 2026-12-09 · **Scope:** whole repository (Express API, React client, config, dependencies)
**Method:** full static review of the server and client code, then live exploit scripts against a running
server, run once before and once after the fixes. Regression tests are in `tests/security.test.ts` and `tests/finance.test.ts`.

## Results

| # | Finding | Severity | Before (live PoC) | After |
|---|---|---|---|---|
| 1 | Passwordless login: `POST /api/public/login {"userId":"usr-4"}` or `{}` returned a token for any user in any tenant | Critical | Confirmed: took over Digonto ADMIN, read member NIDs | Fixed: email + scrypt password; generic 401 |
| 2 | `GET /api/public/orgs` listed every user's email/role/org with no auth | Critical | Confirmed: 4 accounts across 2 tenants | Fixed: removed. `/api/public/config` lists demo accounts only when `DEMO_MODE=true` |
| 3 | Static backdoor session token `demo-progoti-manager` seeded at boot | Critical | Confirmed: 200 as branch manager | Fixed: removed; tokens are 256-bit random |
| 4 | No role enforcement | High | Confirmed: field officer disbursed ৳5,00,000 at 0%, posted a ৳99,99,999 expense, suspended a member | Fixed: permission matrix (`src/server/security.ts`) + branch scoping for non-admins |
| 5 | External-token fallback mapped unknown identities to `users[0]` and trusted the token's `orgId` claim | High | Code review (verifier not wired by default) | Fixed: must match a local user by email; org/role come only from the local record |
| 6 | Ledger accepted another tenant's `branchId` and any `entryDate` string | High | Confirmed: `"1999-01-01; DROP"` stored | Fixed: branch must be in scope; ISO date, not future, ≤ 90 days back; direction derived from category |
| 7 | No idempotency, so retries and double-clicks posted twice | High | Confirmed: same deposit posted twice | Fixed: `Idempotency-Key` required on all money POSTs; duplicates replay the first result |
| 8 | CSV/formula injection in ledger export | High | Confirmed: `=HYPERLINK(...)` exported raw | Fixed: `src/shared/csv.ts` neutralises `= + - @ TAB CR`, escapes quotes, adds UTF-8 BOM |
| 9 | Sessions never expired; no per-user cap | Medium | Confirmed | Fixed: 2 h idle / 12 h absolute, max 5 per user, periodic sweep, logout-all |
| 10 | Rate-limit bypass with a spoofed `X-Forwarded-For` (`trust proxy` always on); limiter memory grows without limit | Medium | Confirmed: 50/50 spoofed requests got through after a 429 | Fixed: proxy trusted only via `TRUST_PROXY`; bounded limiter; login lockout (5 failures per account+IP, 30 attempts per IP, per 15 min) |
| 11 | Missing CSP / X-Frame-Options / HSTS; `X-Powered-By` exposed | Medium | Confirmed | Fixed: strict CSP (prod pages + all API responses), `frame-ancestors 'none'`, HSTS in prod, `no-store` on API |
| 12 | 10 MB JSON bodies accepted unauthenticated | Medium | Confirmed: 9 MB parsed | Fixed: 100 KB limit, returns 413 |
| 13 | Full NID shown to every role and searchable by NID | Medium | Confirmed | Fixed: NID masked (`•••••••••1203`) for field officer/accountant; NID search only for admin/manager |
| 14 | Loans to suspended members; a ৳1 payment counted as a full installment and advanced the due date | Medium | Confirmed | Fixed: ACTIVE members only; installments counted by money received; overpayment rejected |
| 15 | Vite dev `allowedHosts: true` (DNS-rebinding exposure) | Low | Code review | Fixed |
| 16 | No `.gitignore`, no lockfile; `package.json` uninstallable (esbuild/vite conflict) | Low | Confirmed | Fixed |
| 17 | 4 high + 4 moderate npm advisories, all from unused `firebase`/`firebase-admin` and `drizzle-kit` | Low | `npm audit` | Fixed: unused deps removed; `npm audit --omit=dev` = 0. 4 moderate remain in dev-only `drizzle-kit` |
| 18 | No global error handler | Low | Code review | Fixed: JSON 400/413/500, no stack traces |

Also added:
- An append-only **audit log** covering logins (including failures), logouts, and every member, loan, savings, ledger and samity change. Admins and managers can read it at `GET /api/audit`.
- **Integer-taka** validation on all amounts.
- **Sequential per-organization receipt and loan codes**, replacing `Math.random()`.
- **Duplicate-NID** rejection and a **savings lien**: 10% of outstanding loans must stay in savings.
- **Overdue status computed from the due date** instead of fixed seed values.
- A **dashboard trend chart computed from the ledger** instead of hardcoded numbers.

## Permission matrix

| Action | ADMIN | BRANCH_MANAGER | FIELD_OFFICER | ACCOUNTANT |
|---|:-:|:-:|:-:|:-:|
| View data | whole org | own branch | own branch | own branch |
| Register member | ✓ | ✓ | ✓ | |
| Edit / suspend member, view full NID | ✓ | ✓ | | |
| Apply for a loan | ✓ | ✓ | ✓ | |
| Approve / reject a loan application (not one's own) | ✓ | ✓ (approve only up to the approval limit) | | |
| Change organization settings (approval limit) | ✓ | | | |
| Disburse an approved loan | ✓ | ✓ | | |
| Reverse a collection, savings transaction, ledger entry or loan disbursement (not one's own) | ✓ | ✓ | | |
| View the reversals list | ✓ | ✓ | | ✓ |
| Close a day (cash count) | ✓ | own branch | | |
| Reopen the latest day close | ✓ | | | |
| Close a month (final) | ✓ | | | |
| Close a fiscal year (final) | ✓ | | | |
| Add a branch, manage loan products | ✓ | | | |
| View day and month closes | ✓ | ✓ | | ✓ |
| Collect installment | ✓ | ✓ | ✓ | |
| Savings deposit | ✓ | ✓ | ✓ | ✓ |
| Savings withdrawal | ✓ | ✓ | | ✓ |
| Expense / income ledger entry | ✓ | ✓ | | ✓ |
| Create samity, view audit log | ✓ | ✓ | | |
| Submit collection sheet | ✓ | ✓ | ✓ | |
| View SMS log | whole org | own branch | | |
| Create loan product | ✓ | | | |
| Manage staff accounts | any role, any branch | field officers and accountants in own branch | | |
| Change own password | ✓ | ✓ | ✓ | ✓ |
| MIS / financial reports | ✓ | ✓ | | ✓ |

## Known residual risks

1. ~~**User management is missing.**~~ Resolved; see *User management* below.
2. **The session token is kept in `localStorage`.** Sessions are stored server-side as SHA-256 hashes, and the CSP limits XSS risk, but an httpOnly `SameSite=Strict` cookie plus a CSRF token would be stronger.
3. **No MFA or OTP yet.** It's recommended for admins and managers.
4. **Login rate limits are per process.** Use a shared store such as Redis when running more than one instance. Idempotency keys and sessions are already in the database.
5. **Development mode sends no page CSP**, because Vite needs inline scripts. Production is covered.
6. **4 moderate advisories remain in dev-only `drizzle-kit`** (an esbuild dev-server issue). `npm audit --omit=dev` is clean.

**Resolved in Phase 2:**
- Data now lives in PostgreSQL, with migrations.
- Each money operation is a single database transaction with row locks; it writes the cash book, journal and audit row together.
- Idempotency keys and sessions persist across restarts and instances.

**Phase 3 security notes:**
- **Collection sheets** run in a single transaction: a bad entry rolls back the whole batch. They require an Idempotency-Key, so an offline retry replays the first result instead of posting twice. Each entry is checked against the samity and the loan's owner.
- **Offline queue:** queued submissions are tied to the officer who collected them, and only that officer's session can send them. A second user on the same device can't post them under their own name. Cached collection sheets and the session snapshot are cleared on logout and on session expiry. The queue itself is kept, because it holds unsent cash, and logging out with a non-empty queue asks for confirmation. **Residual risk:** localStorage is not encrypted. A lost, unlocked phone exposes the cached sheet (names, balances, masked NID). Require device screen locks under MDM policy.
- **Service worker** never caches `/api/*` responses. It only serves the app shell and hashed assets.
- **SMS:** phone numbers are masked in the log for users without `member:viewPii`, and the log is branch-scoped for managers. Gateway credentials live only in environment variables. Message bodies contain the amount, receipt number and outstanding balance, but no NID. Members can opt out.
- **Receipts** are looked up within the user's org and branch scope; other receipt numbers return 404.
- **APR disclosure:** flat-rate products are converted to an effective annual rate (IRR). Disbursement above 24% is **warned but not blocked**. Decide whether to enforce this once the applicable MRA ceiling is confirmed.

**Reversals** (`src/server/services/reversals.ts`, `tests/reversals.test.ts`, 23 tests, plus a randomised schedule test):
- **Nothing is edited or deleted.** A reversal writes rows with negative amounts and the same category to the cash book and to the collection or savings table, plus a journal entry that mirrors the original. Every report and total nets to zero without special cases. The reversal is dated the day it is made, never back-dated.
- **Loan collections.** Only the latest unreversed collection on a loan can be reversed. The schedule is restored by exactly inverting the payment allocation, and the server refuses unless the principal and service charge it takes back equal what the receipt posted. A randomised test of 300 loans checks that undoing payments newest first restores every earlier state.
- **Savings.** A deposit can't be reversed once the member's savings have fallen below it.
- **Loan disbursements.** Reversed by the loan code, only while no collection on the loan stands (reverse those first, newest first). The loan is kept and marked CANCELLED; a database check makes a cancelled loan with any repayment impossible. Cancelled loans are left out of the outstanding portfolio, dashboard, PAR and MIS reports, collection sheets, SMS reminders, the overdue job and the savings lien, and they take no payments. The member gets an SMS saying the loan was cancelled.
- **Who can reverse.** Only branch managers and admins, and nobody can reverse an entry they recorded. A database check constraint enforces this too. A reason is required.
- **Once only.** Each reference can be reversed once, enforced by a unique index, and two simultaneous attempts produce exactly one reversal. A reversal can't itself be reversed.
- **Visible.** The member gets an SMS. A reprinted receipt is marked CANCELLED, with the reversal number and reason. The cash book and savings lists link each reversal and its original. Every reversal is audited and listed at `GET /api/reversals`.
- **Scope.** Other organizations and branches get 404, and reference numbers are validated before any lookup.

**Day-end and month-end close** (`src/server/periods.ts`, `src/server/routes/periodCloseRoutes.ts`, `tests/period-close.test.ts`, 9 tests):
- **Closed means closed.** Every posting goes through `postJournal` or `recordCashMovements`, which refuse a date on or before the branch's lock date (the later of its last day close and the org's last month close). A database trigger on `journal_entries` and `ledger_entries` enforces the same rule, so a bug or a direct SQL insert can't back-date into a closed period. Corrections go in the current day, as reversals.
- **Append-only books.** Database triggers refuse any UPDATE or DELETE on `journal_entries`, `journal_lines` and `ledger_entries`.
- **No race with the count.** A posting takes a share lock on its branch row and a close takes an exclusive one, so nothing can slip into a day while its cash is being counted.
- **Cash count.** The close records the cash per the books and the cash counted. A difference needs an explanation of at least 10 characters, and a database check enforces this too.
- **Reopen.** Admin only, only the latest close of a branch, never inside a closed month, with a reason. It is audited and the old close stays in the history.
- **Month close.** Admin only, once the month has ended and every branch is day-closed through its end. Months close in order, each once (unique index). It is final, and it stores a snapshot of the trial balance, income statement and per-branch cash.
- **Fiscal year close** (`src/server/fiscalYear.ts`, `tests/fiscal-year.test.ts`, 5 tests). Admin only. The year must have ended, every month in it must be month-closed, and years close in order, once each (unique index). Each branch gets a closing journal entry dated the year end that moves every income and expense balance into Accumulated Surplus (3200). These are the only postings allowed into a closed period: `postJournal` marks them explicitly, and the database trigger accepts one only if a matching `fiscal_year_closes` row (same id, organization and date) exists. The income statement leaves closing entries out, so a closed year still reports its own income and expenses. Month closes and fiscal-year closes are append-only at the database level.
- **Business date.** "Today" is computed in `BUSINESS_TIMEZONE` (default Asia/Dhaka). Before this, between midnight and 06:00 in Dhaka the server still used the previous (UTC) day.

**First-time setup** (`src/server/setup.ts`, `tests/first-setup.test.ts`, 5 tests):
- **Nothing seeded outside demo mode.** A real installation has no users until setup, so there are no default or shared passwords.
- **The setup page can't be claimed by a stranger.** `POST /api/public/setup` needs a setup code: `SETUP_TOKEN`, or a random code printed in the server log at startup. It is compared in constant time and rate-limited per IP.
- **Once only.** The endpoint works only while the database has no organization, and refuses in demo mode. Concurrent attempts are serialised with a table lock, so only one can succeed.
- **Strong admin password.** The first admin's password must meet the normal password rules. Setup is audited.
- **Branches and products.** Only admins add branches (`POST /api/org/branches`, codes assigned automatically, unique per organization) and manage loan products (`PATCH /api/loan-products/:id`, unknown fields refused, changes audited). A product whose terms change can't be used to disburse applications made under the old terms. A switched-off product can't be used for new applications.

**Approval limits** (`src/server/routes/loanApplicationRoutes.ts`, `tests/approval-limits.test.ts`, 5 tests):
- **Exposure, not loan size.** A branch manager may approve only while the member's exposure stays within the organization's limit. Exposure is the new principal, plus principal still owed on open loans, plus any other approved application not yet disbursed. Splitting a large loan into smaller ones does not get around it. The member row is locked during approval, so two approvals can't race past the check.
- **Database backstop.** A trigger on `loan_applications` refuses any move to APPROVED where the principal alone is above the limit and the approver isn't an admin.
- **Rejecting needs no extra authority.** Managers may still reject applications above the limit.
- **Settings.** Only admins change the limit (`PATCH /api/org/settings`, unknown fields refused). Each change is audited with the old and new value. The application list shows the exposure and an "admin approval needed" flag; managers don't see an Approve button on those.
- **Not re-checked at disbursement.** If the limit is lowered after a manager approved, that approval stands until it expires (30 days).

**Loan approval workflow** (`src/server/routes/loanApplicationRoutes.ts`, `tests/loan-applications.test.ts`, 23 tests):
- **No single-step disbursement.** `POST /api/loans` returns 410. A loan exists only after three steps: an application, an approval by a different person, and a disbursement. Only the last step moves money.
- **Maker–checker.** Nobody can approve or reject their own application. A database check constraint enforces this too, so a bug in the API can't bypass it.
- **The approver signs off on exact terms.** Terms are fixed when the application is made. Disbursement takes no parameters, and any body is rejected. If the product's rate, method or frequency changes, or the product is deactivated, approval and disbursement are refused until someone applies again.
- **Approvals lapse** after 30 days. A member suspended after approval can't be disbursed to.
- **Races.** A member can have one open application at a time, enforced by a unique partial index. Two simultaneous applications, or two simultaneous disbursements of one approval, produce exactly one success. Disbursement requires an `Idempotency-Key`, so a retry replays the first result.
- **Scope.** Other organizations get 404. Branch managers see and act only within their branch. Strict schemas reject `status`, `appliedById`, `orgId` and the like.
- **Audit.** Every step is logged. The disbursement entry names both the applicant and the approver.
- **Residual risk.** Any branch manager can approve any amount within product limits. Per-organization approval limits are on the roadmap.

**User management** (`src/server/routes/userRoutes.ts`, `tests/users.test.ts`, 19 tests):
- **Temporary passwords.** The server generates a 16-character random temporary password (about 80 bits) and shows it once, to the person who created the account or reset the password. It is never stored in plain text or logged.
- **Forced password change.** A user with a temporary password gets `403 PASSWORD_CHANGE_REQUIRED` on every endpoint except `/me`, change-password and logout. Outside demo mode, seeded accounts must also change their password at first sign-in.
- **Password policy.** At least 10 characters, not on the common-password list, and not containing the email name. The new password must differ from the current one.
- **Brute force.** Five wrong current passwords on change-password lock that user out of the endpoint for 15 minutes.
- **Who may manage whom.** Field officers and accountants can't manage accounts. Branch managers can create and edit only field officers and accountants in their own branch, and can't promote anyone. No one can change their own role, branch or status, or reset their own password through the admin endpoint.
- **Tenant isolation.** Users in another organization return 404, not 403, so ids can't be probed across tenants.
- **Last admin.** The last active admin of an organization can't be demoted or deactivated. The check locks the admin rows, so two admins demoting each other at the same time can't both succeed.
- **Sessions.** A role, branch or status change, or a password reset, ends all of that user's sessions. Changing your own password keeps your current session and signs out every other device.
- **Mass assignment.** Strict input schemas reject `orgId`, `passwordHash`, `active` on create, `email` on update, and any other unknown field.
- **Audit.** Every create, update, reset and password change, including failed attempts, is written to the audit log without passwords.
- **Demo mode.** The login page lists only the seeded accounts that still use the demo password, never staff created in the app.
- **Residual risk.** Email addresses are unique across all organizations, so creating a user whose email exists in another organization returns 409. That reveals the email is registered somewhere, but not where.

**Phase 3 attack pass** (`tests/attack-phase3.test.ts`, 33 attacks):
- **Fixed — idempotency key reuse with a different body.** Reusing a key with different amounts returned the first result as a new 201 and never posted the new amounts, so a client could show "posted" for money that wasn't. Keys now store a SHA-256 hash of the request body, and a mismatch returns 422 (migration `0002`).
- **Held:**
  - cross-organisation and cross-branch access to sheets, receipts, the SMS log and the MIS report;
  - a foreign member, loan or product inside one's own samity;
  - negative, fractional, string, null and huge amounts;
  - overpayment, including splitting it across two entries in one batch;
  - paying a completed loan;
  - empty, all-zero and over-300-entry batches;
  - smuggling a collector name or date;
  - concurrent duplicate submissions (exactly one posts);
  - malformed keys, injection in receipt numbers, the SMS `limit` parameter, bad date ranges;
  - product rate override, and access by role.

**Simulated pilot** (`tests/pilot.test.ts`): 8 weeks, 2 samities, 16 meetings and 124 receipts. Members include on-time payers, partial payers, skippers and a defaulter. It also covers offline retries, withdrawals against the lien and office expenses. Every simulated day, the following must match an independent model of every taka moved:
- trial balance and balance sheet;
- cash, loans receivable and service-charge income;
- each loan's paid amount and each member's savings;
- overdue status against days past due, and PAR.

At the end it also checks every receipt, SMS receipt and skip counts, reminder dedupe, and the MIS figures. It found one bug: the reminder job's reported count included duplicates and opted-out members. The messages themselves were deduplicated correctly; the count is now fixed.

## How to re-verify

```bash
npm install
npm run lint        # tsc --noEmit
npm test            # 193 tests: security, finance, schedule, accounting, persistence, phase 3, attack pass, users, loan applications, reversals, period close, fiscal year, approval limits, first-time setup, 8-week pilot
npm audit --omit=dev
```
