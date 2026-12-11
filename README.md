# Progoti Microfinance

A web application for managing microfinance operations, loans, savings, and member records for Progoti.

## Features
- Member registration and profile management
- **Loan approval workflow (maker–checker)**: a field officer or manager applies, a *different* manager or admin approves, and only then can the loan be disbursed. Above the organization's approval limit (a member's total exposure, default ৳100,000), only an admin can approve.
- **Reversals**: managers can reverse a mistaken collection, savings transaction, expense or loan disbursement (before any repayment stands) with a stated reason, but never one they recorded themselves. Nothing is deleted; opposite entries are posted, the member is told by SMS, and a reprinted receipt is marked cancelled.
- **Day-end and month-end close**: a manager counts the cash and closes the branch day; nothing can then be posted into it. An admin closes each month once every branch is closed through its end, and closes the fiscal year (July–June by default) into Accumulated Surplus. The journal and cash book are append-only in the database.
- Loan disbursement with a generated **repayment schedule**. Payments are applied to the oldest installment first, service charge before principal.
- **Automatic overdue tracking**, and a **Portfolio-at-Risk** report with ageing buckets and loan-loss provisioning
- Savings deposits and withdrawals, with a lien against outstanding loans
- **Double-entry accounting**: every cash movement posts a balanced journal entry. Includes trial balance, income statement and balance sheet.
- Role-based access (Admin / Branch Manager / Field Officer / Accountant) with branch scoping
- **Staff accounts**: admins and branch managers add staff, change roles and branches, deactivate accounts and reset passwords. New staff get a one-time temporary password and must choose their own at first sign-in.
- Audit log of all sign-ins and money movements
- **Loan products** with flat or **declining-balance** interest. Each product has amount and term limits, and the disbursement preview shows the **effective annual rate**, warning above 24%.
- **Samity collection sheet**: a printable meeting sheet that posts a whole meeting's loan installments and savings in one transaction.
- **Printable Bangla receipts** for every collection and savings transaction. They print, or save as PDF, from the browser.
- **SMS**: Bangla receipts, a reminder the day before an installment is due, and overdue notices. Delivered through a pluggable gateway, with an outbox, retries and member opt-out.
- **MIS report**, per branch: members (including female members), disbursement, OTR, cumulative recovery, PAR > 30 and savings. Exports to CSV.
- **Installable offline app (PWA)** for field officers. The app shell and the last collection sheet work offline. Sheets submitted offline are queued and sent automatically when back online, with no risk of double-posting.

## Run locally

**Prerequisites:** Node.js 22+. No database server is needed for development.

1. `npm install`
2. Copy `.env.example` to `.env`. Keep `DEMO_MODE=true` for demo data; the login page lists the demo accounts and password.
3. `npm run dev`, then open http://localhost:3000

Without `DATABASE_URL`, the app uses **PGlite**, an embedded PostgreSQL, and stores data in `./data/pglite`. It runs the same schema, migrations and SQL as production. Delete that folder to reset the demo data.

## Production

```bash
docker compose up --build        # PostgreSQL 17 + the app on http://localhost:3000
```

To run without Docker, set `DATABASE_URL`, then run `npm run build` and `npm start`. Migrations run automatically on startup. The built server always runs in production mode and refuses to start without a database.

**First-time setup.** A real installation (`DEMO_MODE` off) starts with an empty database. Open the app in a browser and it shows a setup page. Enter the setup code, your organization's details, the first branch and its opening cash, and the first admin account. The setup code is the `SETUP_TOKEN` value if you set one; otherwise it is printed in the server log at startup. Setup works once. Then sign in as the admin and add staff, more branches, loan products and samities from the screens.

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Liveness check |
| `GET /api/ready` | Readiness check (database reachable) |

Logs are JSON lines, one per request, each with an `X-Request-Id`.

**Business date:** day closes, receipts and back-dating limits use the date in `BUSINESS_TIMEZONE` (default `Asia/Dhaka`), whatever time zone the server runs in.

**Backups:** a GitHub Actions job backs up the database every night, encrypted, and test-restores each copy. Setup and restore steps are in [docs/BACKUP.md](docs/BACKUP.md).

**Going live:** Render and Neon settings, `TRUST_PROXY`, keeping a free server awake, and the phone test with field officers are in [docs/GO_LIVE.md](docs/GO_LIVE.md).

**SMS:** set `SMS_PROVIDER=http` and the `SMS_HTTP_*` variables (see `.env.example`) to connect a Bangladeshi SMS gateway. Production defaults to `none`, which queues messages but does not send them. The SMS log is on the *Samity & branches* page.

## Development

| Command | |
|---|---|
| `npm run lint` | Type check |
| `npm test` | Test suites: security, finance, schedule, accounting, persistence, phase 3 (products, collection sheet, receipts, SMS, MIS), a Phase 3 attack pass, user management, and an 8-week simulated pilot |
| `npm run db:generate` | Generate a migration after editing `src/server/db/schema.ts` |

**CI** ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every push and pull request: type check, tests, production build, `npm audit`, Semgrep static analysis and gitleaks secret scanning. Dependabot opens weekly update PRs.

**Code layout:** routes are in `src/server/routes`, the schema in `src/server/db/schema.ts`, loan maths in `src/server/loans/schedule.ts`, accounting in `src/server/accounting.ts`, background jobs in `src/server/jobs.ts`, SMS in `src/server/sms/`, and shared money operations in `src/server/services/payments.ts`. On the client, the offline queue is in `src/client/offlineQueue.ts` and the service worker in `public/sw.js`.

## Security notes

- **Never set `DEMO_MODE=true` in production.** Outside demo mode nothing is seeded; the first admin is created through the first-time setup page, protected by a one-time setup code.
- Set `TRUST_PROXY` only when running behind a reverse proxy.
- See [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md) for the audit findings and the permission matrix.
