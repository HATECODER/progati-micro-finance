import { sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import * as t from './schema.ts';
import { type AccountCode, cashJournalLines, createChartOfAccounts, postJournal } from '../accounting.ts';
import { addDays, addIntervals } from '../finance.ts';
import { allocatePayment, buildFlatSchedule, deriveLoanState } from '../loans/schedule.ts';
import { config, hashPassword, todayIso } from '../security.ts';
import { log } from '../logger.ts';
import type { InstallmentFrequency, LedgerCategory } from '../../shared/types.ts';

const today = todayIso();
const d = (days: number) => addDays(today, days);

const organizations = [
  { id: 'org-progoti', name: 'Progoti Microfinance Foundation', nameBn: 'প্রগতি ক্ষুদ্রঋণ ও সঞ্চয় সংস্থা', code: 'PRG-01', registrationNo: 'MRA-00482-2019', address: 'বাড়ি ১৪, রোড ০৩, মিরপুর-১০, ঢাকা-১২১৬', phone: '+880 1711-220044', defaultInterestRate: 12, savingsLienRate: 10 },
  { id: 'org-digonto', name: 'Digonto Cooperative Society', nameBn: 'দিগন্ত বহুমুখী সমবায় সমিতি', code: 'DGN-02', registrationNo: 'COOP-1193-2021', address: 'স্টেশন রোড, বগুড়া সদর, বগুড়া', phone: '+880 1819-554433', defaultInterestRate: 10, savingsLienRate: 10 },
];

const branches = [
  { id: 'br-mirpur', orgId: 'org-progoti', name: 'Mirpur Main Branch', nameBn: 'মিরপুর প্রধান শাখা', code: 'BR-01', district: 'Dhaka' },
  { id: 'br-savar', orgId: 'org-progoti', name: 'Savar Bazar Branch', nameBn: 'সাভার বাজার শাখা', code: 'BR-02', district: 'Dhaka' },
  { id: 'br-bogura', orgId: 'org-digonto', name: 'Bogura Sadar Branch', nameBn: 'বগুড়া সদর শাখা', code: 'BR-01', district: 'Bogura' },
];

/** Opening cash per branch (illustrative demo figures). */
const OPENING_CASH: Record<string, number> = { 'br-mirpur': 350000, 'br-savar': 120000, 'br-bogura': 90000 };

const samities = [
  { id: 'sam-1', orgId: 'org-progoti', branchId: 'br-mirpur', code: 'SM-101', name: 'Shapla Mohila Samity', nameBn: 'শাপলা মহিলা সমিতি', meetingDay: 'রবিবার (Sunday)', fieldOfficerName: 'মোঃ রফিকুল ইসলাম', village: 'পল্লবী ব্লক-সি' },
  { id: 'sam-2', orgId: 'org-progoti', branchId: 'br-mirpur', code: 'SM-102', name: 'Surjamukhi Udjog Samity', nameBn: 'সূর্যমুখী উদ্যোগ সমিতি', meetingDay: 'মঙ্গলবার (Tuesday)', fieldOfficerName: 'নাজমা আক্তার', village: 'কাজীপাড়া পূর্ব' },
  { id: 'sam-3', orgId: 'org-progoti', branchId: 'br-savar', code: 'SM-201', name: 'Padma Krishi Samity', nameBn: 'পদ্মা কৃষি সমিতি', meetingDay: 'বুধবার (Wednesday)', fieldOfficerName: 'কামরুল হাসান', village: 'আশুলিয়া ঘাট' },
  { id: 'sam-4', orgId: 'org-digonto', branchId: 'br-bogura', code: 'SM-301', name: 'Korotoa Unnayan Samity', nameBn: 'করতোয়া উন্নয়ন সমিতি', meetingDay: 'বৃহস্পতিবার (Thursday)', fieldOfficerName: 'সুব্রত রায়', village: 'সাতমাথা উত্তর' },
];

const users = [
  { id: 'usr-1', orgId: 'org-progoti', branchId: 'br-mirpur', name: 'Tariqul Hasan', nameBn: 'তারিকুল হাসান', email: 'manager@progoti.org', role: 'BRANCH_MANAGER' as const },
  { id: 'usr-2', orgId: 'org-progoti', branchId: 'br-mirpur', name: 'Rafiqul Islam', nameBn: 'মোঃ রফিকুল ইসলাম', email: 'field@progoti.org', role: 'FIELD_OFFICER' as const },
  { id: 'usr-3', orgId: 'org-progoti', branchId: 'br-mirpur', name: 'Farhana Yasmin', nameBn: 'ফারহানা ইয়াসমিন', email: 'accounts@progoti.org', role: 'ACCOUNTANT' as const },
  { id: 'usr-5', orgId: 'org-progoti', branchId: 'br-mirpur', name: 'Nusrat Jahan', nameBn: 'নুসরাত জাহান', email: 'admin@progoti.org', role: 'ADMIN' as const },
  { id: 'usr-4', orgId: 'org-digonto', branchId: 'br-bogura', name: 'Subrata Roy', nameBn: 'সুব্রত রায়', email: 'admin@digonto.org', role: 'ADMIN' as const },
];

const members = [
  { id: 'mem-1', gender: 'F' as const, orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberCode: 'PRG-1001', fullName: 'Amena Begum', fullNameBn: 'আমেনা বেগম', guardianName: 'মোঃ আব্দুর রহিম', phone: '01712-345601', nid: '1988269451203', address: 'বাসা ১২, পল্লবী, মিরপুর', occupation: 'দর্জি ও বুটিকস', joinedAt: '2024-03-14', savingsBalance: 14500 },
  { id: 'mem-2', gender: 'F' as const, orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberCode: 'PRG-1002', fullName: 'Salma Akter', fullNameBn: 'সালমা আক্তার', guardianName: 'জাহিদুল ইসলাম', phone: '01815-778802', nid: '1991269458821', address: 'ব্লক-ডি, মিরপুর-১১', occupation: 'মুদি দোকান', joinedAt: '2024-05-02', savingsBalance: 9800 },
  { id: 'mem-3', gender: 'F' as const, orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberCode: 'PRG-1003', fullName: 'Rasheda Khatun', fullNameBn: 'রাশেদা খাতুন', guardianName: 'সাইফুল ইসলাম', phone: '01911-234903', nid: '1985269453312', address: 'সেকশন-১২, মিরপুর', occupation: 'হাঁস-মুরগি খামার', joinedAt: '2023-11-20', savingsBalance: 21200 },
  { id: 'mem-4', gender: 'M' as const, orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-2', memberCode: 'PRG-1004', fullName: 'Mizanur Rahman', fullNameBn: 'মিজানুর রহমান', guardianName: 'আবুল কাশেম', phone: '01755-609104', nid: '1983269454419', address: 'পূর্ব কাজীপাড়া, মিরপুর', occupation: 'বৈদ্যুতিক সামগ্রী ব্যবসা', joinedAt: '2024-01-10', savingsBalance: 18400 },
  { id: 'mem-5', gender: 'F' as const, orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-2', memberCode: 'PRG-1005', fullName: 'Taslima Nasrin', fullNameBn: 'তাসলিমা নাসরিন', guardianName: 'নজরুল ইসলাম', phone: '01678-112205', nid: '1994269456610', address: 'ইব্রাহিমপুর, ঢাকা', occupation: 'অনলাইন খাবার সরবরাহ', joinedAt: '2024-08-18', savingsBalance: 6400 },
  { id: 'mem-6', gender: 'M' as const, orgId: 'org-progoti', branchId: 'br-savar', samityId: 'sam-3', memberCode: 'PRG-2001', fullName: 'Kamal Hossain', fullNameBn: 'কামাল হোসেন', guardianName: 'হাজি আব্দুল মালেক', phone: '01722-889906', nid: '1980269457701', address: 'আশুলিয়া বাজার, সাভার', occupation: 'সবজি ও কৃষি ব্যবসা', joinedAt: '2024-02-05', savingsBalance: 15600 },
  { id: 'mem-7', gender: 'F' as const, orgId: 'org-digonto', branchId: 'br-bogura', samityId: 'sam-4', memberCode: 'DGN-3001', fullName: 'Mousumi Begum', fullNameBn: 'মৌসুমি বেগম', guardianName: 'আনারুল ইসলাম', phone: '01733-445511', nid: '1990101234567', address: 'সাতমাথা, বগুড়া সদর', occupation: 'তাঁত ও হস্তশিল্প', joinedAt: '2024-04-12', savingsBalance: 12000 },
];

interface SeedLoan {
  id: string; orgId: string; branchId: string; samityId: string; memberId: string; loanCode: string;
  productName: string; purpose: string; principal: number; rate: number; count: number; paid: number;
  frequency: InstallmentFrequency; disbursedOffset: number; nextDueOffset: number;
}

const loansSeed: SeedLoan[] = [
  { id: 'loan-1', orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberId: 'mem-1', loanCode: 'LN-2025-001', productName: 'ক্ষুদ্র ব্যবসা ঋণ (Jagoron)', purpose: 'সেলাই মেশিন ও কাপড় ক্রয়', principal: 40000, rate: 12, count: 40, paid: 20, frequency: 'WEEKLY', disbursedOffset: -140, nextDueOffset: 0 },
  { id: 'loan-2', orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberId: 'mem-2', loanCode: 'LN-2025-002', productName: 'ক্ষুদ্র ব্যবসা ঋণ (Jagoron)', purpose: 'মুদি দোকানের মালামাল বৃদ্ধি', principal: 50000, rate: 12, count: 40, paid: 16, frequency: 'WEEKLY', disbursedOffset: -112, nextDueOffset: 0 },
  { id: 'loan-3', orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-1', memberId: 'mem-3', loanCode: 'LN-2025-003', productName: 'কৃষি ও খামার ঋণ (Agrosor)', purpose: 'খামারের খাদ্য ও বাচ্চা ক্রয়', principal: 30000, rate: 12, count: 30, paid: 20, frequency: 'WEEKLY', disbursedOffset: -154, nextDueOffset: -7 },
  { id: 'loan-4', orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-2', memberId: 'mem-4', loanCode: 'LN-2025-004', productName: 'উদ্যোক্তা ঋণ (Udyog)', purpose: 'দোকানে নতুন ইলেকট্রিক পণ্য', principal: 60000, rate: 12, count: 24, paid: 8, frequency: 'MONTHLY', disbursedOffset: -240, nextDueOffset: 3 },
  { id: 'loan-5', orgId: 'org-progoti', branchId: 'br-mirpur', samityId: 'sam-2', memberId: 'mem-5', loanCode: 'LN-2024-091', productName: 'ক্ষুদ্র ব্যবসা ঋণ (Jagoron)', purpose: 'কিচেন সরঞ্জাম ক্রয়', principal: 20000, rate: 12, count: 20, paid: 20, frequency: 'WEEKLY', disbursedOffset: -200, nextDueOffset: -60 },
  { id: 'loan-6', orgId: 'org-progoti', branchId: 'br-savar', samityId: 'sam-3', memberId: 'mem-6', loanCode: 'LN-2025-005', productName: 'কৃষি ও খামার ঋণ (Agrosor)', purpose: 'মৌসুমী সবজি চাষ ও পরিবহন', principal: 40000, rate: 12, count: 40, paid: 15, frequency: 'WEEKLY', disbursedOffset: -105, nextDueOffset: 0 },
  { id: 'loan-7', orgId: 'org-digonto', branchId: 'br-bogura', samityId: 'sam-4', memberId: 'mem-7', loanCode: 'DG-2025-001', productName: 'হস্তশিল্প ঋণ', purpose: 'তাঁতের সুতা ও রঙ ক্রয়', principal: 25000, rate: 10, count: 25, paid: 5, frequency: 'WEEKLY', disbursedOffset: -35, nextDueOffset: 0 },
];

const RF = 'মোঃ রফিকুল ইসলাম';
const FY = 'ফারহানা ইয়াসমিন';

const savingsSeed = [
  { id: 'sav-1', orgId: 'org-progoti', branchId: 'br-mirpur', memberId: 'mem-1', type: 'DEPOSIT' as const, amount: 500, balanceAfter: 14500, transactedAt: d(0), recordedBy: RF, receiptNo: 'SAV-501', note: 'সাপ্তাহিক বাধ্যতামূলক সঞ্চয়' },
  { id: 'sav-2', orgId: 'org-progoti', branchId: 'br-mirpur', memberId: 'mem-2', type: 'DEPOSIT' as const, amount: 400, balanceAfter: 9800, transactedAt: d(-2), recordedBy: RF, receiptNo: 'SAV-500', note: 'সাপ্তাহিক সঞ্চয় জমা' },
  { id: 'sav-3', orgId: 'org-progoti', branchId: 'br-mirpur', memberId: 'mem-4', type: 'WITHDRAWAL' as const, amount: 1500, balanceAfter: 18400, transactedAt: d(-5), recordedBy: FY, receiptNo: 'WDL-204', note: 'পারিবারিক প্রয়োজনে আংশিক উত্তোলন' },
];

const ledgerSeed: Array<{ id: string; orgId: string; branchId: string; entryDate: string; referenceNo: string; category: LedgerCategory; description: string; amount: number; memberId?: string; loanId?: string; recordedBy: string }> = [
  { id: 'led-1', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(-14), referenceNo: 'LN-2025-002', category: 'LOAN_DISBURSEMENT', description: 'ঋণ বিতরণ: সালমা আক্তার (PRG-1002)', amount: 50000, memberId: 'mem-2', loanId: 'loan-2', recordedBy: 'তারিকুল হাসান' },
  { id: 'led-2', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(-7), referenceNo: 'RCP-8801', category: 'LOAN_REPAYMENT_PRINCIPAL', description: 'কিস্তি আসল আদায়: আমেনা বেগম (কিস্তি #২০)', amount: 1000, memberId: 'mem-1', loanId: 'loan-1', recordedBy: RF },
  { id: 'led-3', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(-7), referenceNo: 'RCP-8801', category: 'SERVICE_CHARGE_INCOME', description: 'সার্ভিস চার্জ আয়: আমেনা বেগম (কিস্তি #২০)', amount: 120, memberId: 'mem-1', loanId: 'loan-1', recordedBy: RF },
  { id: 'led-4', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(-5), referenceNo: 'WDL-204', category: 'SAVINGS_WITHDRAWAL', description: 'সঞ্চয় উত্তোলন: মিজানুর রহমান (PRG-1004)', amount: 1500, memberId: 'mem-4', recordedBy: FY },
  { id: 'led-5', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(-3), referenceNo: 'EXP-109', category: 'OPERATING_EXPENSE', description: 'শাখা অফিস ভাড়া ও বিদ্যুৎ বিল (মিরপুর)', amount: 14500, recordedBy: FY },
  { id: 'led-6', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(0), referenceNo: 'RCP-8812', category: 'LOAN_REPAYMENT_PRINCIPAL', description: 'কিস্তি আসল আদায়: সালমা আক্তার (কিস্তি #১৬)', amount: 1250, memberId: 'mem-2', loanId: 'loan-2', recordedBy: RF },
  { id: 'led-7', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(0), referenceNo: 'RCP-8812', category: 'SERVICE_CHARGE_INCOME', description: 'সার্ভিস চার্জ আয়: সালমা আক্তার (কিস্তি #১৬)', amount: 150, memberId: 'mem-2', loanId: 'loan-2', recordedBy: RF },
  { id: 'led-8', orgId: 'org-progoti', branchId: 'br-mirpur', entryDate: d(0), referenceNo: 'SAV-501', category: 'SAVINGS_DEPOSIT', description: 'সঞ্চয় জমা: আমেনা বেগম (PRG-1001)', amount: 500, memberId: 'mem-1', recordedBy: RF },
  { id: 'led-9', orgId: 'org-digonto', branchId: 'br-bogura', entryDate: d(0), referenceNo: 'DG-2025-001', category: 'SAVINGS_DEPOSIT', description: 'সঞ্চয় জমা: মৌসুমি বেগম (DGN-3001)', amount: 600, memberId: 'mem-7', recordedBy: 'সুব্রত রায়' },
];

const collectionsSeed = [
  { id: 'col-1', orgId: 'org-progoti', branchId: 'br-mirpur', loanId: 'loan-1', memberId: 'mem-1', installmentNo: 20, amount: 1120, principalPortion: 1000, serviceChargePortion: 120, collectedAt: d(-7), collectedBy: RF, receiptNo: 'RCP-8801' },
  { id: 'col-2', orgId: 'org-progoti', branchId: 'br-mirpur', loanId: 'loan-2', memberId: 'mem-2', installmentNo: 16, amount: 1400, principalPortion: 1250, serviceChargePortion: 150, collectedAt: d(0), collectedBy: RF, receiptNo: 'RCP-8812' },
];

/** Default loan products (illustrative; each organization configures its own). */
const DEFAULT_PRODUCTS: Record<string, Array<Omit<typeof t.loanProducts.$inferInsert, 'id' | 'orgId'>>> = {
  'org-progoti': [
    { name: 'Jagoron Small Business', nameBn: 'ক্ষুদ্র ব্যবসা ঋণ (জাগরণ)', interestMethod: 'FLAT', interestRate: 12, frequency: 'WEEKLY', defaultInstallments: 46, minAmount: 5000, maxAmount: 100000, maxInstallments: 52 },
    { name: 'Agrosor Agriculture', nameBn: 'কৃষি ও খামার ঋণ (অগ্রসর)', interestMethod: 'DECLINING', interestRate: 24, frequency: 'MONTHLY', defaultInstallments: 12, minAmount: 10000, maxAmount: 300000, maxInstallments: 24 },
    { name: 'Udyog Enterprise', nameBn: 'উদ্যোক্তা ঋণ (উদ্যোগ)', interestMethod: 'DECLINING', interestRate: 22, frequency: 'MONTHLY', defaultInstallments: 24, minAmount: 50000, maxAmount: 1000000, maxInstallments: 36 },
  ],
  'org-digonto': [
    { name: 'Handicraft', nameBn: 'হস্তশিল্প ঋণ', interestMethod: 'FLAT', interestRate: 10, frequency: 'WEEKLY', defaultInstallments: 25, minAmount: 5000, maxAmount: 80000, maxInstallments: 50 },
    { name: 'Savings-backed', nameBn: 'সঞ্চয়ভিত্তিক ঋণ', interestMethod: 'DECLINING', interestRate: 20, frequency: 'MONTHLY', defaultInstallments: 12, minAmount: 5000, maxAmount: 200000, maxInstallments: 24 },
  ],
};

/** Idempotent reference data, applied on every start so older databases get new defaults. */
export async function ensureReferenceData(db: Db): Promise<void> {
  for (const [orgId, products] of Object.entries(DEFAULT_PRODUCTS)) {
    const [org] = await db.select({ id: t.organizations.id }).from(t.organizations).where(sql`${t.organizations.id} = ${orgId}`);
    if (!org) continue;
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.loanProducts).where(sql`${t.loanProducts.orgId} = ${orgId}`);
    if (Number(n) > 0) continue;
    await db
      .insert(t.loanProducts)
      .values(products.map((p, i) => ({ ...p, id: `prd-${orgId.replace('org-', '')}-${i + 1}`, orgId })))
      .onConflictDoNothing();
  }
}

const countersSeed: Array<[string, number]> = [
  ['org-progoti:RCP', 8812], ['org-progoti:SAV', 501], ['org-progoti:WDL', 204], ['org-progoti:EXP', 109],
  ['org-progoti:LN', 5], ['org-progoti:MEM', 1005], ['org-digonto:LN', 1], ['org-digonto:MEM', 3001],
];

export async function seedIfEmpty(db: Db): Promise<void> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(t.organizations);
  if (Number(n) > 0) {
    await ensureReferenceData(db);
    return;
  }

  const password = config.demoMode ? process.env.DEMO_PASSWORD || 'progoti-demo-2026' : process.env.SEED_USER_PASSWORD;
  if (!password) log.warn('seed.no_password', { hint: 'Set DEMO_MODE=true or SEED_USER_PASSWORD; seeded users cannot sign in.' });

  await db.transaction(async (tx) => {
    await tx.insert(t.organizations).values(organizations);
    for (const o of organizations) await createChartOfAccounts(tx, o.id);
    await tx.insert(t.branches).values(branches);
    await tx.insert(t.samities).values(samities);
    // Outside demo mode SEED_USER_PASSWORD is shared by every seeded account, so each person must replace it.
    const mustChangePassword = config.demoMode ? 0 : 1;
    await tx
      .insert(t.users)
      .values(users.map((u) => ({ ...u, passwordHash: password ? hashPassword(password) : null, mustChangePassword })));
    // Inserted oldest-last so default newest-first ordering shows mem-1 / loan-1 first.
    await tx.insert(t.members).values([...members].reverse().map((m) => ({ ...m, status: 'ACTIVE' as const })));

    const principalOutstandingByBranch = new Map<string, number>();
    for (const l of [...loansSeed].reverse()) {
      const serviceCharge = Math.round((l.principal * l.rate) / 100);
      const nextDue = d(l.nextDueOffset);
      // Anchor the schedule so installment (paid + 1) falls on the seeded next due date.
      const firstDue = addIntervals(nextDue, l.frequency, -l.paid);
      const rows = buildFlatSchedule({ principal: l.principal, serviceCharge, count: l.count, frequency: l.frequency, firstDueDate: firstDue });
      for (const r of rows.slice(0, l.paid)) allocatePayment(rows, r.principalDue + r.serviceChargeDue, r.dueDate);
      const state = deriveLoanState(rows, today);
      await tx.insert(t.loans).values({
        id: l.id, orgId: l.orgId, branchId: l.branchId, samityId: l.samityId, memberId: l.memberId, loanCode: l.loanCode,
        productName: l.productName, purpose: l.purpose, principalAmount: l.principal, interestRate: l.rate, serviceCharge,
        totalPayable: l.principal + serviceCharge, installmentCount: l.count, installmentAmount: rows[0].principalDue + rows[0].serviceChargeDue,
        frequency: l.frequency, disbursedAt: d(l.disbursedOffset), ...state,
      });
      await tx.insert(t.loanInstallments).values(rows.map((r) => ({ loanId: l.id, ...r })));
      principalOutstandingByBranch.set(l.branchId, (principalOutstandingByBranch.get(l.branchId) ?? 0) + l.principal - state.principalPaid);
    }

    await tx.insert(t.installmentCollections).values(collectionsSeed);
    await tx.insert(t.savingsTransactions).values([...savingsSeed].reverse());
    await tx.insert(t.ledgerEntries).values(
      ledgerSeed.map((e) => ({ ...e, direction: e.category === 'LOAN_DISBURSEMENT' || e.category === 'SAVINGS_WITHDRAWAL' || e.category === 'OPERATING_EXPENSE' ? ('OUTFLOW' as const) : ('INFLOW' as const) })),
    );
    await tx.insert(t.counters).values(countersSeed.map(([key, value]) => ({ key, value })));

    // ---- Double-entry: journal each seeded cash-book reference, then an opening entry per branch
    // sized so that ending balances equal the seeded loan portfolio, member savings and cash.
    const openingDate = d(-400);
    for (const b of branches) {
      const rows = ledgerSeed.filter((e) => e.branchId === b.id);
      const effect = new Map<AccountCode, number>(); // net debit per account from seeded rows
      for (const ref of [...new Set(rows.map((r) => r.referenceNo))]) {
        const group = rows.filter((r) => r.referenceNo === ref);
        const lines = cashJournalLines(group);
        for (const ln of lines) effect.set(ln.code, (effect.get(ln.code) ?? 0) + (ln.debit ?? 0) - (ln.credit ?? 0));
        await postJournal(tx, { orgId: b.orgId, branchId: b.id, entryDate: group[0].entryDate, referenceNo: ref, description: group[0].description, sourceType: 'seed', createdBy: 'system', lines });
      }
      const target: Partial<Record<AccountCode, number>> = {
        '1010': OPENING_CASH[b.id] ?? 0,
        '1200': principalOutstandingByBranch.get(b.id) ?? 0,
        '2100': -members.filter((m) => m.branchId === b.id).reduce((s, m) => s + m.savingsBalance, 0),
      };
      const opening = (Object.keys(target) as AccountCode[]).map((code) => ({ code, net: (target[code] ?? 0) - (effect.get(code) ?? 0) }));
      const plug = -opening.reduce((s, o) => s + o.net, 0);
      opening.push({ code: '3100', net: plug });
      await postJournal(tx, {
        orgId: b.orgId, branchId: b.id, entryDate: openingDate, referenceNo: `OPEN-${b.code}`, description: 'প্রারম্ভিক স্থিতি (Opening balances)',
        sourceType: 'opening', createdBy: 'system',
        lines: opening.map((o) => (o.net >= 0 ? { code: o.code, debit: o.net } : { code: o.code, credit: -o.net })),
      });
    }
  });
  await ensureReferenceData(db);
  log.info('seed.done', { organizations: organizations.length, members: members.length, loans: loansSeed.length });
}
