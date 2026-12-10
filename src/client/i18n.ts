export type Lang = 'bn' | 'en';

export function formatBDT(amount: number, lang: Lang = 'bn'): string {
  const formatted = new Intl.NumberFormat(lang === 'bn' ? 'en-IN' : 'en-US', {
    maximumFractionDigits: 0,
  }).format(Math.round(amount));
  return `৳${formatted}`;
}

export function formatDate(dateStr: string, lang: Lang = 'bn'): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const COPY = {
  bn: {
    brand: 'প্রগতি',
    brandSub: 'ক্ষুদ্রঋণ ও হিসাব ব্যবস্থা',
    navDashboard: 'ড্যাশবোর্ড',
    navMembers: 'সদস্য তালিকা',
    navLoans: 'ঋণ ও কিস্তি',
    navSavings: 'সঞ্চয় হিসাব',
    navLedger: 'হিসাব লেজার',
    navOrg: 'সমিতি ও শাখা',
    switchTenant: 'প্রতিষ্ঠান / ভূমিকা',
    todayCollection: 'আজকের আদায়',
    totalOutstanding: 'মোট ঋণ স্থিতি',
    totalSavings: 'মোট সঞ্চয় তহবিল',
    activeMembers: 'সক্রিয় সদস্য',
    overduePortfolio: 'বকেয়া / মেয়াদোত্তীর্ণ',
    collectionRate: 'আদায়ের হার',
    samityPerformance: 'সমিতি ভিত্তিক সারসংক্ষেপ',
    monthlyTrend: 'মাসিক বিতরণ ও আদায়',
    recentTransactions: 'সাম্প্রতিক লেজার এন্ট্রি',
    addMember: 'নতুন সদস্য ভর্তি',
    disburseLoan: 'নতুন ঋণ বিতরণ',
    applyLoan: 'নতুন ঋণ আবেদন',
    collectInstallment: 'কিস্তি আদায়',
    savingsTx: 'সঞ্চয় জমা / উত্তোলন',
    addExpense: 'ব্যয় / আয় এন্ট্রি',
    addSamity: 'নতুন সমিতি যোগ করুন',
    searchPlaceholder: 'নাম, কোড বা মোবাইল দিয়ে খুঁজুন...',
    allSamities: 'সকল সমিতি',
    status: 'অবস্থা',
    active: 'সক্রিয়',
    inactive: 'নিষ্ক্রিয়',
    suspended: 'স্থগিত',
    overdue: 'বকেয়া',
    completed: 'পরিশোধিত',
    deposit: 'জমা',
    withdrawal: 'উত্তোলন',
    inflow: 'আয় / জমা',
    outflow: 'ব্যয় / প্রদান',
    netBalance: 'নিট নগদ স্থিতি',
    exportCsv: 'CSV ডাউনলোড',
  },
  en: {
    brand: 'PROGOTI',
    brandSub: 'Microfinance Core',
    navDashboard: 'Dashboard',
    navMembers: 'Members',
    navLoans: 'Loans & Installments',
    navSavings: 'Savings',
    navLedger: 'Financial Ledger',
    navOrg: 'Samities & Org',
    switchTenant: 'Tenant / Role',
    todayCollection: "Today's Collection",
    totalOutstanding: 'Loan Portfolio',
    totalSavings: 'Total Savings',
    activeMembers: 'Active Members',
    overduePortfolio: 'Overdue / PAR',
    collectionRate: 'Recovery Rate',
    samityPerformance: 'Samity Performance',
    monthlyTrend: 'Monthly Disbursement & Recovery',
    recentTransactions: 'Recent Ledger Entries',
    addMember: 'Register Member',
    disburseLoan: 'Disburse Loan',
    applyLoan: 'New loan application',
    collectInstallment: 'Collect Installment',
    savingsTx: 'Savings Entry',
    addExpense: 'Record Expense / Income',
    addSamity: 'Add Samity',
    searchPlaceholder: 'Search by name, code, or phone...',
    allSamities: 'All Samities',
    status: 'Status',
    active: 'Active',
    inactive: 'Inactive',
    suspended: 'Suspended',
    overdue: 'Overdue',
    completed: 'Completed',
    deposit: 'Deposit',
    withdrawal: 'Withdrawal',
    inflow: 'Inflow',
    outflow: 'Outflow',
    netBalance: 'Net Cash Position',
    exportCsv: 'Export CSV',
  },
} as const;
