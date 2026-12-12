# To-do: ready for a pilot branch

The goal is simple: one real branch uses Progoti for its daily work, and real users tell us what to change. Build only what that needs. Everything else waits for their feedback.

Day-to-day work already in place: members, loan applications and approval, disbursement, the collection sheet (including offline), savings, expenses, receipts, reversals, day and month close, and reports. The list below is what is still missing for a branch to start using it.

## 1. Before the pilot (must have)

- [x] **Start with a clean system.** Outside demo mode a new installation starts empty and shows a first-time setup page: the organization, the first branch with its opening cash, and the first admin. It is protected by a one-time setup code.
- [x] **Add branches from the screen.** Admins add branches, with their opening cash, on the Organization page.
- [x] **Manage loan products from the screen.** Admins add, edit and switch off products on the Organization page.
- [x] **Bring in existing members and running loans.** Savings from the paper register are entered at registration with **Existing member** ticked; running loans with **Existing loan (from paper)** on the Loans page: member, terms, date disbursed, amount repaid. Neither moves cash, so the day-close count stays right; mistakes are reversed like any entry. See [USER_GUIDE.md](USER_GUIDE.md) section 2.5.
- [x] **Member passbook / statement.** One printable page per member: savings history, each loan's schedule and every payment, with cancelled entries shown. **Passbook** button on the Members page; see [USER_GUIDE.md](USER_GUIDE.md) section 3.3.
- [x] **Daily backup.** Every night GitHub backs up the database, encrypts it, test-restores it and keeps it for 30 days. Setup, the restore drill and a real restore are in [BACKUP.md](BACKUP.md). *Still to do once the live database exists: add the two secrets and do the restore drill (BACKUP.md sections 1 and 3).*
- [ ] **Put it online for the branch.** One server with HTTPS and a domain. Test it on the phones field officers actually use (usually Android with Chrome), including the offline collection sheet on a weak network. *Running on Render with Neon. Checklist in [GO_LIVE.md](GO_LIVE.md); Auto-Deploy on, `TRUST_PROXY=3`, keep-awake on, nightly backup green (Neon is Postgres 18, so `PG_MAJOR=18`). Still to do: the test on real phones (section 7) and the restore drill ([BACKUP.md](BACKUP.md) section 3).*
- [x] **Bangla quick guide for staff.** One short page per role, from [USER_GUIDE.md](USER_GUIDE.md). Done: [public/guide-bn.html](../public/guide-bn.html), served at `/guide-bn.html` and opened by the **নির্দেশিকা / Guide** button in the app header. It prints one role per page.

- [x] **Pilot polish.** The collection sheet shows one card per member on phones (no sideways scrolling). An admin closes **Paper entry** per branch once its paper registers are in, after which opening savings and running loans can no longer be entered there (reopenable, audited).

## 2. During the pilot (2–4 weeks, one branch)

- [ ] Run Progoti alongside the paper registers for the first 2 weeks. At each day close, the cash count must match both.
- [ ] Each week, ask each role three questions: what took too long, what was confusing, and what did you still have to do on paper?
- [ ] Keep a simple feedback list (date, who, what happened, how often). Fix blockers within a few days; keep wishes for later. *Built in: staff press **মতামত / Feedback** in the header; the admin's **Feedback** tab lists it (who, role, branch, page), marks items seen or done, and downloads CSV.*

## 3. Wait for feedback (do not build yet)

These are in [ROADMAP.md](ROADMAP.md). Pick them up only when pilot users ask for them:

- Write-offs, waivers, rescheduling and loan top-ups.
- Enforcing an interest-rate ceiling (currently a warning).
- bKash / Nagad collections, and a real SMS gateway (set up, but off by default).
- Exact MRA report formats beyond the current MIS report.
- Alerts and fraud checks (collections outside meeting days and similar).
- Two-factor sign-in and formal security testing (needed before scaling beyond the pilot).
