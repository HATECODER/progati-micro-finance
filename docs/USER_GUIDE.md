# Progoti: how to use it, step by step

This guide is for the staff of a branch: admin, branch manager, field officer and accountant. It follows a normal working day. Screen names are given in English, with Bangla in brackets where staff will see them. Switch the language any time with the **EN / বাংলা** button at the top right.

A full Bangla guide, tab by tab and role by role, opens from the **নির্দেশিকা / Guide** button in the app header (`/manual-bn.html`). A short printable version, one page per role, is at `/guide-bn.html`.

## Who does what

| Role | Main daily work |
|---|---|
| **Field officer** | Registers members, applies for loans, runs the samity meeting and posts the collection sheet, takes savings deposits. |
| **Branch manager** | Approves loans and disburses them, cancels mistakes (reversals), counts the cash and closes the day. Manages the branch's staff. |
| **Accountant** | Records expenses and other income, savings deposits and withdrawals, and checks the reports. |
| **Admin** (head office) | Everything above for every branch, plus large-loan approvals, month and fiscal-year closing, staff accounts and settings. |

Nobody can approve, disburse or cancel their own work: a second person must always do it. This is deliberate, and it protects staff as well as the organization.

---

## 1. Signing in

1. Open the Progoti web address in Chrome (on a phone or a computer).
2. Enter your **email** and **password** and press **Sign in**.
3. **First sign-in:** you were given a temporary password. Progoti asks you to choose your own before anything else. Use at least 10 characters, and don't reuse the temporary one.
4. To change your password later, press the **key icon** at the top right.
5. Press the **sign-out icon** at the top right when you finish, especially on a shared computer. You are signed out on your own after 2 hours of inactivity.
6. **Something wrong, unclear or missing?** Press **Feedback [মতামত]** at the top right, pick **Problem**, **Confusing** or **Wish**, write a line or two and press **Send**. Your name, role, branch and the page you are on are added for you. An admin reads every message in the **Feedback** tab, marks it **Seen** or **Done**, and can download the list as CSV for the weekly pilot review.

---

## 2. One-time setup (admin and branch manager)

Do this once, before the branch starts.

### 2.0 First start of a new installation (admin)
1. Open the Progoti web address. A new installation shows **Set up your organization**.
2. Enter the **setup code**. Whoever installed the server gives it to you; it is printed in the server log when the server starts.
3. Fill in the three parts:
   - **Organization:** name in Bangla and English; a **short code** of 2–6 letters, which starts every member code (for example SHP-1001); MRA registration number, address and phone.
   - **First branch:** name, district, and the **opening cash**: the cash in the branch today. The first day close counts against this figure.
   - **Admin account:** your name, email and a password of at least 10 characters.
4. Press **Complete setup**, then **Go to sign in**, and sign in with that email and password.

### 2.1 Branches and loan products (admin) (Samities & Org)
1. **Branches:** press **Add branch**. Enter the name, district and opening cash. The branch code (BR-02, BR-03...) is given automatically.
2. **Loan products:** press **Add product**. Enter:
   - the name in Bangla and English;
   - the **interest method**: *flat*, a % of the principal for the whole term, or *declining balance*, a % per year;
   - the rate, and weekly or monthly installments;
   - the usual and maximum number of installments;
   - the smallest and largest loan.
3. Press **Save**. The list shows each product's **effective annual rate**; red means above 24%.
4. To change a product, press the **pencil**. To stop new loans under it, press **Switch off**. Running loans don't change. Applications already made under the old terms must be cancelled and made again.

### 2.2 Staff accounts (Staff [কর্মী])
1. Open **Staff** and press **Add staff**.
2. Enter the name in English and Bangla, the email they will sign in with, the role and the branch.
3. Press **Create**. Copy the **temporary password** shown and give it to the person privately. It is shown only once.
4. If someone forgets their password, press **Reset** on their row to get a new temporary password.
5. When someone leaves, press **Deactivate**. Their sign-in stops at once; their past work stays on record.

### 2.3 Samities (Samities & Org [সমিতি ও শাখা])
1. Open **Samities & Org** and press **Add Samity** [নতুন সমিতি যোগ করুন].
2. Enter the branch, the samity name in Bangla and English, the meeting day, the field officer and the village.
3. Press **Save**.

### 2.4 Loan approval limit (admin only)
1. On the same page, find **Loan approval limit**.
2. Enter the largest amount a branch manager may approve for one member. This counts the new loan plus what the member still owes. Above it, an admin must approve.
3. Press **Save**.

### 2.5 Moving a branch from paper (branch manager or admin, once)
A branch that already has members and running loans on paper enters them once, on the day it starts using Progoti. **No cash moves** while you do this: the day-close cash count only includes money that really changes hands.

Before you start:
- Count the branch's cash. That is the **opening cash** entered when the branch was set up (section 2.0 or 2.1).
- Bring the samity registers, savings registers and every member's loan card.

**For each member:**
1. Register the member as usual (section 3.1).
2. In **Initial Savings**, enter the savings balance from the paper register, and tick **Existing member: this is their savings from the paper records**. Without the tick, Progoti treats the amount as cash received today and the day's cash count will be wrong.

**For each loan still being repaid:**
1. Open **Loans** and press **Existing loan (from paper)**.
2. Choose the member and the loan product, or **Other terms** for a loan that matches no product (enter its name, rate and weekly or monthly).
3. Enter, from the loan card:
   - the **amount disbursed** and the **number of installments**;
   - the **date disbursed**;
   - the **total repaid so far** (principal and service charge together);
   - the purpose.
4. Check the **installment** and **total payable** shown against the loan card. If they differ, the amount, rate or number of installments is wrong: correct it before saving.
5. Press **Add loan**. Progoti rebuilds the schedule from the disbursement date and marks off what has been repaid, oldest installments first. If the member is behind, the loan shows as **Overdue** with the arrears, exactly as on paper.

Fully repaid loans need not be entered. The loan shows **From paper** in the loan list and on the passbook; the dates of past repayments are not known, so the passbook shows them as one line, **Paid before (earlier records)**. From now on, collect on it like any other loan.

**At the end of the first day,** close the day as usual (section 9): the cash counted should equal the opening cash plus that day's real collections, minus real payments.

**When the branch has finished,** an admin closes **Paper entry** for that branch on the Organization page (**Samities & Org → Branches → Close**). After that the **Existing member** tick and the **Existing loan (from paper)** button no longer appear for the branch, and the server refuses such entries, so nobody can later add savings or loans that no cash stands behind. An admin can **Reopen** it if a forgotten register turns up. Both are recorded in the audit log.

**A mistake?** Another manager or admin reverses it (section 8): type the receipt number of the savings (it starts **OPN-**) or the loan code into **Reverse by reference number** on the Ledger page. Then enter it again correctly.

---

## 3. Members

### 3.1 Register a member (Members [সদস্য তালিকা])
1. Open **Members** and press **Register Member** [নতুন সদস্য ভর্তি].
2. Fill in:
   - full name in Bangla and English, gender, guardian's name;
   - mobile number and National ID (NID);
   - address and occupation;
   - samity;
   - **initial savings**, if they deposit money on joining.
3. Leave **Send SMS receipts and reminders** ticked unless the member says no.
4. Press **Register Member** at the bottom of the form. The member gets a member code (for example PRG-1006).

### 3.2 Find a member
Type a name, code or mobile number in the search box. You can also filter by samity or status.

### 3.3 Passbook / statement (anyone in the branch)
Use this when a member asks what they have paid, or when the member's record and the branch's record don't agree.
1. In **Members**, find the member and press **Passbook** [পাসবই] on their row.
2. The passbook shows, oldest first:
   - the member's details;
   - every savings deposit and withdrawal, with the balance after each;
   - for each loan: the terms, the full installment schedule (paid, part paid, due or overdue), and every payment with its receipt number and who collected it.
3. Cancelled entries stay on the page, marked in red, next to the reversal that cancelled them. Nothing disappears, so the member can see exactly what happened.
4. Savings or repayments brought over from paper records appear as one **opening balance** line, so the totals still add up.
5. Press **Print / PDF** to print it, or to save it as a PDF and send it to the member. It has signature lines for the member, the field officer and the branch manager.

To settle a dispute, compare the member's receipts with the receipt numbers in the passbook. A receipt the member holds that is not in the passbook (or is marked cancelled) needs the branch manager.

---

## 4. Loans

Every loan goes through three steps, done by at least two different people:
**apply → approve → disburse**.

### 4.1 Apply (field officer or manager) (Loans [ঋণ ও কিস্তি])
1. Open **Loans** and press **New loan application** [নতুন ঋণ আবেদন].
2. Select the member.
3. Choose a **loan product**. Its rate and rules are set by head office. Use **Custom terms** only if head office allows it.
4. Enter the **principal**, the **number of installments** and the **purpose**.
5. Check the preview: the installment amount, total payable and the effective annual rate. A rate shown in red is above 24%; check it before you continue.
6. Press **Submit application**. The application now appears under **Loan applications** as *Pending*.

A member can have only one open application at a time.

### 4.2 Approve or reject (another manager, or an admin)
1. Under **Loan applications**, find the pending application.
2. Check the member, the amount and the terms.
3. Press **Approve** (you can add a note), or **Reject** and write the reason.
   - If you made the application yourself, you'll see *Needs another approver*. Someone else must decide.
   - If you see **Admin approval needed**, the member's total loans would be above the limit. Only an admin can approve; a manager can still reject.
4. An approval is valid for **30 days**. After that, the application must be cancelled and made again.

### 4.3 Disburse (manager or admin)
1. Count out the cash for the member.
2. Under **Loan applications**, press **Disburse** on the approved application and confirm.
3. The loan is created with its repayment schedule, starting today. The cash leaves the branch's cash book.
4. To see or print the schedule, press the **calendar icon** on the loan's row in the loan list.

---

## 5. The samity meeting: collection sheet (field officer)

This is the main daily job. One sheet covers everything collected at one samity meeting.

### 5.1 Before the meeting
1. Open **Collection Sheet** [আদায় শিট].
2. Choose the **samity** and the **meeting date** (today).
3. The sheet lists every member with:
   - the installment **due today**;
   - any **arrears** (overdue amounts), and the loan **outstanding**;
   - the member's **savings** balance.
4. Optional: press **Print sheet** and take the paper to the meeting.
5. Going somewhere without signal? Open the sheet while online; Progoti keeps a copy on the phone, which you can see offline.

### 5.2 At the meeting
On a phone the sheet shows one card per member, with a **Loan paid** box for each loan and a **Savings** box; on a computer or a printout it is a table. Both work the same way.

1. For each member, the **loan** column is already filled with the amount due today.
   - If they pay a different amount, change it.
   - If they pay nothing, clear it.
2. Enter any **savings** deposit in the savings column.
3. Check **Total collected** at the bottom against the cash in your hand.

### 5.3 Posting the sheet
1. Press **Post sheet**. Each payment gets a receipt number, and the receipts open on screen.
2. Press **Print / PDF** to print or share the receipts. Members also get an SMS receipt.
3. **No signal?** Press **Save offline**. The sheet is kept on the phone and sent on its own when you are back online. You can also press **Send now**. Don't clear the phone's browser data before it is sent.
4. If a saved sheet is refused by the server (for example, the day was already closed), the screen says so. Show it to your manager.

### 5.4 Collecting one installment outside a meeting
1. Open **Loans**, find the loan and press **Collect Installment** [কিস্তি আদায়].
2. Enter the amount and an optional note, then press **Confirm Collection**. The receipt opens; print it or give the number.

---

## 6. Savings (Savings [সঞ্চয় হিসাব])

1. Open **Savings** and press **Savings Entry** [সঞ্চয় জমা / উত্তোলন].
2. Choose the member, **Deposit** or **Withdrawal**, the amount and an optional note.
3. Press **Confirm**. A receipt number is given.

Some rules:
- Field officers can take deposits. Only managers, accountants and admins can pay out withdrawals.
- A member with a loan must keep part of their savings while the loan is running (the *lien*). A withdrawal that would go below it is refused, and the message says how much is available.

---

## 7. Expenses and other income (Ledger [হিসাব লেজার])

For branch costs (rent, electricity, stationery) and other income:

1. Open **Ledger** and press **Record Expense / Income** [ব্যয় / আয় এন্ট্রি].
2. Choose the branch, **Operating Expense** or **Other Income**, a description and the amount.
3. Press **Save Entry**.

The ledger also shows every cash movement (the cash book): disbursements, collections, savings and expenses. **Export CSV** downloads it for Excel.

---

## 8. Correcting a mistake (reversal) (manager or admin)

Nothing in Progoti is ever edited or deleted. A mistake is cancelled by a **reversal**, which posts the opposite entry today and keeps both on record.

1. Open **Ledger** and find the entry, for example by searching its receipt number.
2. Press **Reverse** on its row. Or type the receipt number or loan code into **Reverse by reference number** and press **Find**.
3. Read the summary and write the **reason** (required). Press **Confirm reversal**.
4. The member gets an SMS, and a reprinted receipt shows **CANCELLED**.

Rules:
- You can't reverse an entry you recorded yourself; another manager or admin must.
- For a loan, reverse the **latest** collection first, then the one before it.
- A **loan disbursement** can be reversed only after every collection on it has been reversed. The loan is then marked **Cancelled**; take the full amount back in cash.
- If the day is already closed, the reversal is still posted, dated today. That is correct.
- Savings and loans brought over from paper (section 2.5) are reversed the same way, by their **OPN-** number or loan code. No cash is involved; a paper loan can be reversed only while no collection made in Progoti stands on it.

---

## 9. End of the day: count the cash and close the day (manager)

Do this every working day after the last transaction.

1. Count all the branch's cash: the vault plus the cash box.
2. Open **Ledger**. At the top is **Day-end and month-end close** [দিন ও মাস শেষ বন্ধ].
3. Press **Close day** [দিন বন্ধ করুন] on your branch.
4. Check the date (today) and the **cash per the books**.
5. Enter the **cash counted**.
   - If it matches, you'll see *Cash agrees with the books*.
   - If it doesn't, Progoti shows **over** or **short** by how much. Write what happened (at least 10 characters), for example: "Torn ৳100 note returned to bank".
6. Press **Close day**.

After this, nothing can be posted on that day or any day before it. Anything that comes up later is posted today, usually as a reversal.

Closed a day too early? Ask an **admin** to **Reopen** it. Open **History** in the close panel; reopen is allowed only for the most recent close, with a reason.

---

## 10. End of the month and the year (admin)

### 10.1 Month close
1. Every branch must have closed every day up to the last day of the month.
2. In the close panel, press **Close a month**. Choose the month; last month is filled in for you.
3. Check the summary: income, expenses, surplus, and whether the trial balance is **balanced**. If anything blocks the close, the message says what (for example, "Savar branch is day-closed only through 28 November").
4. Tick the confirmation and press **Close month**. A closed month is **final**: it can't be reopened.

### 10.2 Fiscal-year close (once a year, after June closes)
1. Close every month up to June first.
2. Press **Close fiscal year**. The year is filled in, for example 2025-26.
3. Check each branch's income, expenses and surplus.
4. Tick the confirmation and press **Close fiscal year**. The year's surplus moves to **Accumulated Surplus**. This is final.

### 10.3 Backups (admin)
The database is backed up automatically every night. Once a week, check that the backups are working; once a month, keep a copy on an office computer or USB drive. The steps are in [BACKUP.md](BACKUP.md).

---

## 11. Reports (Reports [প্রতিবেদন])

| Report | What it shows | When to use it |
|---|---|---|
| **Portfolio at Risk** | Overdue loans, how many days late, and the provision required | Weekly, to plan follow-up visits |
| **MIS / MRA report** | Members, loans, recovery, savings and arrears per branch for a period | Monthly reporting |
| **Trial Balance** | Every account's debit and credit; must show **Balanced** | Month end |
| **Income Statement** | Income, expenses and surplus for a period | Month and year end |
| **Balance Sheet** | Assets, liabilities and equity on a date | Month and year end |

The **Dashboard** shows today's collection, total outstanding, savings, overdue loans and a summary per samity.

---

## 12. A normal day at a glance

| Time | Who | What |
|---|---|---|
| Morning | Field officer | Open the collection sheet for today's samity (while online). |
| Meeting | Field officer | Enter amounts, post the sheet (or save offline), give receipts. |
| Office hours | Manager | Approve and disburse loans; handle savings withdrawals. |
| Office hours | Accountant | Record expenses and income; check the cash book. |
| As needed | Manager | Reverse mistakes, with a reason. |
| Evening | Manager | Count the cash and **close the day**. |
| Month end | Admin | Check that every branch closed every day; **close the month**; print the reports. |

---

## 13. Common problems

| Message or problem | What it means | What to do |
|---|---|---|
| "The books for this branch are closed through …" | That day is closed. | Post it today instead; for a mistake, use a reversal. |
| "Needs another approver" / "You recorded this entry" | You can't approve or cancel your own work. | Ask another manager or admin. |
| "Admin approval needed" | The member's total loans are above the approval limit. | Ask an admin to approve. |
| "Amount exceeds outstanding balance" | The payment is more than the loan still owes. | Collect only what is owed; put the rest in savings. |
| A withdrawal is refused | The member must keep part of their savings while a loan runs. | Pay out at most the available amount shown. |
| The sheet says *Offline* | No internet. | Press **Save offline**; it is sent when you're back online. |
| Signed out suddenly | Inactive for 2 hours, or your role changed. | Sign in again. |
| Anything else that is wrong or confusing | | Press **Feedback [মতামত]** and write what happened. |
