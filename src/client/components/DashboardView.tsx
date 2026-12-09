import { ArrowDownLeft, ArrowUpRight, AlertTriangle, PiggyBank, Users, Wallet, TrendingUp } from 'lucide-react';
import type { DashboardSummary } from '../../shared/types.ts';
import { COPY, formatBDT, formatDate, type Lang } from '../i18n.ts';

interface DashboardViewProps {
  data: DashboardSummary;
  lang: Lang;
  onQuickNavigate: (tab: 'members' | 'loans' | 'savings' | 'ledger') => void;
}

export function DashboardView({ data, lang, onQuickNavigate }: DashboardViewProps) {
  const t = COPY[lang];
  const { kpis, samityBreakdown, monthlySeries, recentLedger } = data;
  const maxSeriesVal = Math.max(1, ...monthlySeries.flatMap((m) => [m.disbursed, m.collected]));

  return (
    <div className="space-y-6">
      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <button
          type="button"
          onClick={() => onQuickNavigate('loans')}
          className="group rounded-xl border border-[#DCE2DA] bg-white p-5 text-left transition hover:border-[#0F5E48]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#5B6862] uppercase">
              {t.totalOutstanding}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#EAF4F0] text-[#0F5E48]">
              <Wallet className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num mt-3 text-2xl font-semibold text-[#18221E]">
            {formatBDT(kpis.totalOutstanding, lang)}
          </p>
          <div className="mt-2 flex items-center justify-between text-xs text-[#5B6862]">
            <span>
              {lang === 'bn' ? `চলমান ঋণ: ${kpis.activeLoans}টি` : `Active Loans: ${kpis.activeLoans}`}
            </span>
            <span className="font-mono-num font-medium text-[#0F5E48]">
              {kpis.collectionRate}% {t.collectionRate}
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onQuickNavigate('ledger')}
          className="group rounded-xl border border-[#DCE2DA] bg-white p-5 text-left transition hover:border-[#0F5E48]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#5B6862] uppercase">
              {t.todayCollection}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#EAF4F0] text-[#0F5E48]">
              <TrendingUp className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num mt-3 text-2xl font-semibold text-[#0F5E48]">
            {formatBDT(kpis.todayCollection, lang)}
          </p>
          <p className="mt-2 text-xs text-[#5B6862]">
            {lang === 'bn'
              ? `মোট বিতরণ: ${formatBDT(kpis.totalDisbursed, lang)}`
              : `Total Disbursed: ${formatBDT(kpis.totalDisbursed, lang)}`}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onQuickNavigate('savings')}
          className="group rounded-xl border border-[#DCE2DA] bg-white p-5 text-left transition hover:border-[#0F5E48]/50"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#5B6862] uppercase">
              {t.totalSavings}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FEF6E6] text-[#B4690E]">
              <PiggyBank className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num mt-3 text-2xl font-semibold text-[#18221E]">
            {formatBDT(kpis.totalSavings, lang)}
          </p>
          <p className="mt-2 text-xs text-[#5B6862]">
            {lang === 'bn'
              ? `${kpis.activeMembers} জন সক্রিয় সদস্য`
              : `${kpis.activeMembers} of ${kpis.totalMembers} members active`}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onQuickNavigate('loans')}
          className="group rounded-xl border border-[#DCE2DA] bg-white p-5 text-left transition hover:border-[#B93815]/40"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium tracking-wide text-[#5B6862] uppercase">
              {t.overduePortfolio}
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FDECE8] text-[#B93815]">
              <AlertTriangle className="h-4 w-4" />
            </span>
          </div>
          <p className="font-mono-num mt-3 text-2xl font-semibold text-[#B93815]">
            {formatBDT(kpis.overdueAmount, lang)}
          </p>
          <p className="mt-2 text-xs text-[#5B6862]">
            {lang === 'bn'
              ? `${kpis.overdueLoans}টি বকেয়া ঋণ হিসাব`
              : `${kpis.overdueLoans} overdue loan accounts`}
          </p>
        </button>
      </div>

      {/* Main Analytics + Samity Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Monthly Chart */}
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5 lg:col-span-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#18221E]">{t.monthlyTrend}</h2>
            <div className="flex items-center gap-3 text-xs text-[#5B6862]">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#0F5E48]" />
                {lang === 'bn' ? 'আদায়' : 'Collected'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#C7D3CC]" />
                {lang === 'bn' ? 'বিতরণ' : 'Disbursed'}
              </span>
            </div>
          </div>

          <div className="mt-6 flex h-48 items-end justify-between gap-2 border-b border-[#E7ECE6] pb-2">
            {monthlySeries.map((item) => {
              const disbH = Math.max(8, Math.round((item.disbursed / maxSeriesVal) * 160));
              const colH = Math.max(8, Math.round((item.collected / maxSeriesVal) * 160));
              return (
                <div key={item.month} className="flex flex-1 flex-col items-center gap-2">
                  <div className="flex items-end gap-1">
                    <div
                      title={`${lang === 'bn' ? 'বিতরণ' : 'Disbursed'}: ${formatBDT(item.disbursed, lang)}`}
                      style={{ height: `${disbH}px` }}
                      className="w-3.5 rounded-t bg-[#C7D3CC] transition-all sm:w-4"
                    />
                    <div
                      title={`${lang === 'bn' ? 'আদায়' : 'Collected'}: ${formatBDT(item.collected, lang)}`}
                      style={{ height: `${colH}px` }}
                      className="w-3.5 rounded-t bg-[#0F5E48] transition-all sm:w-4"
                    />
                  </div>
                  <span className="text-[11px] font-medium text-[#5B6862]">{item.month}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Samity Summary */}
        <div className="rounded-xl border border-[#DCE2DA] bg-white p-5 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold text-[#18221E]">{t.samityPerformance}</h2>
            <span className="flex items-center gap-1 text-xs text-[#5B6862]">
              <Users className="h-3.5 w-3.5" />
              {samityBreakdown.length} {lang === 'bn' ? 'টি সমিতি' : 'Samities'}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#E7ECE6] text-xs text-[#5B6862]">
                  <th className="pb-2.5 font-medium">{lang === 'bn' ? 'সমিতির নাম' : 'Samity'}</th>
                  <th className="pb-2.5 font-medium">{lang === 'bn' ? 'সদস্য' : 'Members'}</th>
                  <th className="pb-2.5 text-right font-medium">{lang === 'bn' ? 'ঋণ স্থিতি' : 'Outstanding'}</th>
                  <th className="pb-2.5 text-right font-medium">{lang === 'bn' ? 'সঞ্চয়' : 'Savings'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0F3EE]">
                {samityBreakdown.map((s) => (
                  <tr key={s.samityId} className="hover:bg-[#FAFBF9]">
                    <td className="py-3 pr-3">
                      <p className="font-medium text-[#18221E]">
                        {lang === 'bn' ? s.samityNameBn : s.samityName}
                      </p>
                      <p className="text-xs text-[#5B6862]">{s.meetingDay}</p>
                    </td>
                    <td className="py-3">
                      <span className="font-mono-num text-sm text-[#18221E]">{s.memberCount}</span>
                      {s.overdueCount > 0 && (
                        <span className="ml-2 inline-block rounded bg-[#FDECE8] px-1.5 py-0.5 text-[11px] font-medium text-[#B93815]">
                          {s.overdueCount} {t.overdue}
                        </span>
                      )}
                    </td>
                    <td className="font-mono-num py-3 text-right font-medium text-[#18221E]">
                      {formatBDT(s.outstanding, lang)}
                    </td>
                    <td className="font-mono-num py-3 text-right text-[#0F5E48]">
                      {formatBDT(s.savings, lang)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Recent Ledger Activity */}
      <div className="rounded-xl border border-[#DCE2DA] bg-white p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#18221E]">{t.recentTransactions}</h2>
          <button
            type="button"
            onClick={() => onQuickNavigate('ledger')}
            className="text-xs font-semibold text-[#0F5E48] hover:underline"
          >
            {lang === 'bn' ? 'সম্পূর্ণ লেজার দেখুন →' : 'View full ledger →'}
          </button>
        </div>

        <div className="divide-y divide-[#F0F3EE]">
          {recentLedger.map((entry) => (
            <div key={entry.id} className="flex items-center justify-between gap-4 py-3">
              <div className="flex items-center gap-3">
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    entry.direction === 'INFLOW'
                      ? 'bg-[#EAF4F0] text-[#0F5E48]'
                      : 'bg-[#FDECE8] text-[#B93815]'
                  }`}
                >
                  {entry.direction === 'INFLOW' ? (
                    <ArrowDownLeft className="h-4 w-4" />
                  ) : (
                    <ArrowUpRight className="h-4 w-4" />
                  )}
                </span>
                <div>
                  <p className="text-sm font-medium text-[#18221E]">{entry.description}</p>
                  <p className="text-xs text-[#5B6862]">
                    <span className="font-mono-num">{entry.referenceNo}</span> · {formatDate(entry.entryDate, lang)} ·{' '}
                    {entry.recordedBy}
                  </p>
                </div>
              </div>
              <span
                className={`font-mono-num shrink-0 text-sm font-semibold ${
                  entry.direction === 'INFLOW' ? 'text-[#0F5E48]' : 'text-[#B93815]'
                }`}
              >
                {entry.direction === 'INFLOW' ? '+' : '-'}
                {formatBDT(entry.amount, lang)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
