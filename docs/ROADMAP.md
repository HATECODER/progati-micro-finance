# Progoti — Gap Analysis & TODO

> **Current focus:** get one pilot branch working day to day, then build from real user feedback. See [TODO.md](TODO.md) for the short list. The items below wait for that feedback.

**Date:** 2026-12-10

**Compared against:**
- **Apache Fineract / Mifos X**, the main open-source core-banking system for microfinance.
- **Typical Bangladesh MFI practice under MRA rules**:
  - weekly samity meetings;
  - a 24% service-charge ceiling, calculated on the declining balance;
  - a minimum interest rate on member savings;
  - a risk fund (loan insurance);
  - regulatory returns to MRA and PKSF.

> Items marked **(verify)** depend on an MRA circular that must be checked before building.

## What Progoti already has

| Area | Status |
|---|---|
| Members, samities, branches, multi-tenant orgs | ✅ |
| Loan products (flat or declining), schedule, oldest-installment-first payment allocation | ✅ |
| Overdue tracking, PAR ageing buckets, loan-loss provisioning | ✅ |
| Savings deposit and withdrawal, with a lien | ✅ (one savings type only) |
| Double-entry journal, trial balance, income statement, balance sheet | ✅ |
| Roles with branch scoping, audit log, idempotent money posts | ✅ |
| Collection sheet, offline PWA, Bangla receipts, SMS outbox | ✅ |
| Branch MIS report and CSV export | ✅ |

The core ledger and the collection flow match Fineract's level. The gaps are in the **loan lifecycle**, **savings products**, **period controls**, **user administration** and **regulatory reporting**.

---

## TODO — features

### P0: needed before a real pilot

- [x] **User management.** Create, deactivate and transfer staff between branches. Admins can reset passwords, and users must change their password on first login. *(Was residual risk #1 in SECURITY_AUDIT.md.)*
- [x] **Loan approval workflow (maker–checker).** The flow is now application → approval → disbursement:
  - a field officer (or manager) applies;
  - a *different* branch manager or admin approves or rejects;
  - disbursement happens as a separate step, and is the only one that moves money.
- [x] **Approval limits.** When a member's total exposure (the new principal plus principal still owed on open loans) is above a limit the organization sets (default ৳100,000; 0 = every loan), an admin must approve instead of a branch manager. Admins change the limit on the Organization page; changes are audited.
- [x] **Reversals.** Reverse a mistaken collection, deposit, withdrawal or manual ledger entry. Each reversal posts a contra journal entry, requires a stated reason and is written to the audit log. Nothing posted is ever edited or deleted.
- [x] **Disbursement reversal.** Reverse a loan disbursed in error, allowed only while no collection on it stands. The loan is kept, marked CANCELLED, and drops out of the portfolio, PAR, collection sheets, reminders and the savings lien.
- [x] **Day-end / month-end close.**
  - A manager counts the branch cash and closes the day. A difference from the books must be explained, and is recorded.
  - Nothing can be posted on or before a closed date, enforced in the API and by a database trigger. The journal and cash book are append-only at the database level.
  - Only an admin can reopen a day, and only the latest close, with a reason.
  - An admin closes a month once every branch is day-closed through its end. Months close in order; a month close is final and stores a snapshot of the trial balance, income statement and branch cash.
  - The business date follows `BUSINESS_TIMEZONE` (default Asia/Dhaka), not UTC.
- [x] **Fiscal year close.** An admin closes a fiscal year (July–June by default, set per organization) once every month in it is closed. A closing entry per branch, dated the year end, carries income and expenses into Accumulated Surplus (3200). Years close in order, once, and finally.
- [ ] **Enforce the interest-rate ceiling.** Turn the >24% warning into a hard block, configurable per organization. **(verify** the current MRA circular**)**

### P1: parity with established MFI systems

- [ ] **Savings products**:
  - compulsory weekly savings;
  - voluntary savings;
  - DPS / term deposits with maturity;
  - interest accrual and posting at a minimum rate **(verify)**.
- [ ] **Risk fund / loan insurance.** Collect a fee at disbursement, and on a member's death waive the outstanding balance against the fund.
- [ ] **Loan lifecycle events**:
  - early settlement with a service-charge rebate;
  - rescheduling;
  - write-off, with recovery of written-off loans tracked separately;
  - waiver.
- [ ] **Holiday calendar.** Shift installments off holidays and non-meeting days. Fineract supports this.
- [ ] **Grace period** and **loan cycles**: the 2nd, 3rd … loan for a member, with ceilings that grow each cycle.
- [ ] **Member KYC**:
  - nominee;
  - photo;
  - NID document upload;
  - guarantor(s);
  - member transfer between samities;
  - member exit with a savings payout settled against loans.
- [ ] **Reports**:
  - per-field-officer portfolio;
  - collection efficiency;
  - MRA / PKSF statutory returns **(verify** formats**)**;
  - a member passbook / statement.
- [ ] **Bank and mobile-money accounts.** Cash-in-bank ledger accounts, bank deposits and withdrawals, and bKash/Nagad collections with a reference number.

### P2: later

- [ ] Credit bureau check (MRA MFI-CIB) before disbursement **(verify** API availability**)**
- [ ] Inter-branch transactions and fund transfers between head office and branches
- [ ] Fixed assets and depreciation
- [ ] Data import from spreadsheets for migrating existing MFIs
- [ ] A public REST API with an OpenAPI spec (also makes fuzzing possible, see below)

---

## TODO — security testing and hardening

See [SECURITY_AUDIT.md](SECURITY_AUDIT.md) for what was already tested (18 findings fixed, 33-attack pass, 103 tests).

### Automation (do first; there is no CI today)

- [x] **GitHub Actions CI** on every push and PR ([ci.yml](../.github/workflows/ci.yml)). It runs:
  - `npm run lint`;
  - `npm test`;
  - `npm run build`;
  - `npm audit` (production dependencies: any advisory fails; all dependencies: high or critical fails).
- [x] **SAST:** Semgrep in CI (`p/javascript`, `p/typescript`, `p/react`, `p/nodejs`, `p/owasp-top-ten`). Findings fail the build.
- [x] **Secret scanning in CI:** gitleaks over the full history ([.gitleaks.toml](../.gitleaks.toml)).
- [ ] **Secret scanning before commit:** a gitleaks pre-commit hook.
- [x] **Dependency updates:** Dependabot for npm, GitHub Actions and the Docker base image ([dependabot.yml](../.github/dependabot.yml)).
- [ ] **Container scan:** Trivy on the Docker image. Also run as a non-root user and use a read-only filesystem where possible.

### Authentication and sessions

- [ ] Move the session token from `localStorage` to an httpOnly, `Secure`, `SameSite=Strict` cookie, plus a CSRF token. *(Residual risk #2.)*
- [ ] TOTP MFA for Admin and Branch Manager. *(Residual risk #3.)*
- [x] Password policy: at least 10 characters, a common-password list, and no email name in the password.
- [ ] Check new passwords against a breached-password list (for example, the Have I Been Pwned k-anonymity API).
- [ ] Shared rate-limit store, such as Redis or a Postgres table, for running more than one instance. *(Residual risk #4.)*
- [ ] Tests for the new features:
  - privilege escalation through user management (a manager must not be able to create an admin, or users in another branch);
  - password-reset token reuse and expiry.

### Data protection

- [ ] Encrypt NID and phone numbers at rest (column-level), and keep a blind index for the duplicate-NID check.
- [ ] Postgres row-level security on `org_id`, as defence in depth behind the app's scoping.
- [ ] Make the audit log tamper-evident: chain each row's hash to the previous one, and revoke `UPDATE`/`DELETE` on the table from the app's database role.
- [ ] Encrypted backups with a **tested restore** drill, plus a retention policy.
- [ ] Encrypt the offline cache in the PWA, or shorten its lifetime, for lost phones. *(Phase 3 residual risk.)*

### Dynamic testing

- [ ] OWASP ZAP baseline and full scan against a staging build. Use the production build, because development mode has no page CSP.
- [ ] API fuzzing with Schemathesis, once the OpenAPI spec exists.
- [ ] Concurrency and load test with k6. Run parallel collections on one loan and parallel collection-sheet submits, and confirm the books still balance.
- [ ] Extend the attack suite to every new P0/P1 feature:
  - approve your own loan (maker = checker);
  - reverse a reversal;
  - ~~post into a closed period~~ (done: `tests/period-close.test.ts`);
  - exceed the rate cap through a product edit;
  - write off another branch's loan.
- [ ] A manual penetration test against **OWASP ASVS Level 2** before go-live.

### Fraud and operations controls (microfinance-specific)

- [x] Maker–checker on loan disbursement.
- [x] Maker–checker on reversals: nobody can reverse an entry they recorded.
- [ ] Maker–checker on write-off, waiver and large withdrawals.
- [ ] Alerts for:
  - collections posted outside meeting days;
  - the same officer repeatedly reversing entries;
  - "ghost" members (duplicate phone or address);
  - cash balance going negative.
- [ ] A staff-rotation report: how long each officer has worked the same samity.
