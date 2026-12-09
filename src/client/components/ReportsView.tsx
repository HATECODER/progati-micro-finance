import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, RefreshCw } from 'lucide-react';
import type { BalanceSheetReport, IncomeStatementReport, ParReport, ReportLine, TrialBalanceReport, UserRole } from '../../shared/types.ts';
import { api, type MisReport, type MisRow } from '../api.ts';
import { toCsv } from '../../shared/csv.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

type ReportKey = 'par' | 'mis' | 'trial' | 'income' | 'balance';

interface ReportsViewProps {
  lang: Lang;
  role: UserRole;
  onNotify: (msg: string, isError?: boolean) => void;
}

const ACCOUNT_ROLES: UserRole[] = ['ADMIN', 'BRANCH_MANAGER', 'ACCOUNTANT'];
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 7)}-01`;

const card = 'rounded-xl border border-[#DCE2DA] bg-white';
const th = 'px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-[#5B6862]';
const td = 'px-4 py-2.5 text-sm';
const num = 'font-mono-num text-right';

function BalancedBadge({ ok, lang }: { ok: boolean; lang: Lang }) {
  return ok ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF4F0] px-2.5 py-1 text-xs font-semibold text-[#0F5E48]">
      <CheckCircle2 className="h-3.5 w-3.5" /> {lang === 'bn' ? 'মিলেছে' : 'Balanced'}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-[#FDECE7] px-2.5 py-1 text-xs font-semibold text-[#B93815]">
      <AlertTriangle className="h-3.5 w-3.5" /> {lang === 'bn' ? 'মেলেনি' : 'Out of balance'}
    </span>
  );
}

type MisFormat = 'n' | 'bdt' | 'pct';
const MIS_INDICATORS: Array<{ key: keyof MisRow; en: string; bn: string; fmt: MisFormat }> = [
  { key: 'members', en: 'Members (end of period)', bn: 'সদস্য সংখ্যা', fmt: 'n' },
  { key: 'activeMembers', en: 'Active members', bn: 'সক্রিয় সদস্য', fmt: 'n' },
  { key: 'femaleMembers', en: 'Female members', bn: 'নারী সদস্য', fmt: 'n' },
  { key: 'newMembers', en: 'New members in period', bn: 'নতুন সদস্য', fmt: 'n' },
  { key: 'borrowers', en: 'Active borrowers', bn: 'চলমান ঋণগ্রহীতা', fmt: 'n' },
  { key: 'loansDisbursed', en: 'Loans disbursed (no.)', bn: 'ঋণ বিতরণ (সংখ্যা)', fmt: 'n' },
  { key: 'amountDisbursed', en: 'Amount disbursed', bn: 'ঋণ বিতরণ (টাকা)', fmt: 'bdt' },
  { key: 'collectedInPeriod', en: 'Loan collection in period', bn: 'ঋণ আদায়', fmt: 'bdt' },
  { key: 'dueInPeriod', en: 'Installments due in period', bn: 'আদায়যোগ্য কিস্তি', fmt: 'bdt' },
  { key: 'otrPercent', en: 'On-time recovery (OTR)', bn: 'সময়মতো আদায়ের হার (OTR)', fmt: 'pct' },
  { key: 'cumulativeRecoveryPercent', en: 'Cumulative recovery rate', bn: 'ক্রমপুঞ্জিত আদায়ের হার', fmt: 'pct' },
  { key: 'principalOutstanding', en: 'Principal outstanding', bn: 'ঋণ স্থিতি (আসল)', fmt: 'bdt' },
  { key: 'arrears', en: 'Overdue amount', bn: 'খেলাপি টাকা', fmt: 'bdt' },
  { key: 'par30Percent', en: 'PAR > 30 days', bn: 'PAR > ৩০ দিন', fmt: 'pct' },
  { key: 'savingsBalance', en: 'Member savings balance', bn: 'সঞ্চয় স্থিতি', fmt: 'bdt' },
  { key: 'savingsDeposits', en: 'Savings deposits in period', bn: 'সঞ্চয় জমা', fmt: 'bdt' },
  { key: 'savingsWithdrawals', en: 'Savings withdrawals in period', bn: 'সঞ্চয় উত্তোলন', fmt: 'bdt' },
];

function formatMis(v: unknown, fmt: MisFormat, lang: Lang): string {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (fmt === 'bdt') return formatBDT(n, lang);
  if (fmt === 'pct') return `${n.toFixed(1)}%`;
  return n.toLocaleString(lang === 'bn' ? 'bn-BD' : 'en-US');
}

function downloadMisCsv(mis: MisReport) {
  const cols = [...mis.rows, ...(mis.total ? [mis.total] : [])];
  const header = ['Indicator', 'সূচক', ...cols.map((c) => c.branch)];
  const rows = MIS_INDICATORS.map((ind) => [ind.en, ind.bn, ...cols.map((c) => c[ind.key] ?? '')]);
  // BOM so Excel opens Bangla text as UTF-8; toCsv() neutralises formula injection.
  const blob = new Blob(['\uFEFF', toCsv(header, rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `progoti-mis-${mis.from}-to-${mis.to}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function LinesTable({ title, lines, total, lang }: { title: string; lines: ReportLine[]; total: number; lang: Lang }) {
  return (
    <div>
      <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[#5B6862]">{title}</h4>
      <table className="w-full">
        <tbody className="divide-y divide-[#EEF1EC]">
          {lines.map((l) => (
            <tr key={l.code}>
              <td className={`${td} text-[#5B6862]`}>
                <span className="font-mono-num mr-2 text-xs">{l.code}</span>
                {lang === 'bn' ? l.nameBn : l.name}
              </td>
              <td className={`${td} ${num}`}>{formatBDT(l.amount, lang)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className={td}>{lang === 'bn' ? 'মোট' : 'Total'}</td>
            <td className={`${td} ${num}`}>{formatBDT(total, lang)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function ReportsView({ lang, role, onNotify }: ReportsViewProps) {
  const canAccounts = ACCOUNT_ROLES.includes(role);
  const [tab, setTab] = useState<ReportKey>('par');
  const [loading, setLoading] = useState(false);
  const [asOf, setAsOf] = useState(today());
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [par, setPar] = useState<ParReport | null>(null);
  const [trial, setTrial] = useState<TrialBalanceReport | null>(null);
  const [income, setIncome] = useState<IncomeStatementReport | null>(null);
  const [balance, setBalance] = useState<BalanceSheetReport | null>(null);
  const [mis, setMis] = useState<MisReport | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'par') setPar(await api.getParReport());
      if (tab === 'mis') setMis(await api.getMisReport(from, to));
      if (tab === 'trial') setTrial(await api.getTrialBalance(asOf));
      if (tab === 'income') setIncome(await api.getIncomeStatement(from, to));
      if (tab === 'balance') setBalance(await api.getBalanceSheet(asOf));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load report', true);
    } finally {
      setLoading(false);
    }
  }, [tab, asOf, from, to, onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const tabs: Array<{ key: ReportKey; label: string; show: boolean }> = [
    { key: 'par', label: lang === 'bn' ? 'ঝুঁকিপূর্ণ পোর্টফোলিও (PAR)' : 'Portfolio at Risk', show: true },
    { key: 'mis', label: lang === 'bn' ? 'MIS / MRA প্রতিবেদন' : 'MIS / MRA report', show: canAccounts },
    { key: 'trial', label: lang === 'bn' ? 'রেওয়ামিল' : 'Trial Balance', show: canAccounts },
    { key: 'income', label: lang === 'bn' ? 'আয়-ব্যয় বিবরণী' : 'Income Statement', show: canAccounts },
    { key: 'balance', label: lang === 'bn' ? 'স্থিতিপত্র' : 'Balance Sheet', show: canAccounts },
  ];

  const dateInput = 'rounded-lg border border-[#DCE2DA] px-2.5 py-1.5 text-xs outline-none focus:border-[#0F5E48]';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {tabs.filter((x) => x.show).map((x) => (
            <button
              key={x.key}
              type="button"
              onClick={() => setTab(x.key)}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium ${tab === x.key ? 'bg-[#0F5E48] text-white' : 'border border-[#DCE2DA] bg-white text-[#5B6862] hover:text-[#18221E]'}`}
            >
              {x.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {(tab === 'trial' || tab === 'balance') && (
            <label className="flex items-center gap-1.5 text-xs text-[#5B6862]">
              {lang === 'bn' ? 'তারিখ পর্যন্ত' : 'As of'}
              <input type="date" value={asOf} max={today()} onChange={(e) => setAsOf(e.target.value)} className={dateInput} />
            </label>
          )}
          {(tab === 'income' || tab === 'mis') && (
            <>
              <input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={dateInput} />
              <span className="text-xs text-[#5B6862]">–</span>
              <input type="date" aria-label="To" value={to} min={from} max={today()} onChange={(e) => setTo(e.target.value)} className={dateInput} />
            </>
          )}
          {tab === 'mis' && mis && (
            <button
              type="button"
              onClick={() => downloadMisCsv(mis)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-2.5 py-1.5 text-xs text-[#5B6862] hover:text-[#18221E]"
            >
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
          )}
          <button type="button" onClick={() => void load()} aria-label="Refresh" className="rounded-lg border border-[#DCE2DA] bg-white p-2 text-[#5B6862]">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {tab === 'par' && par && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: lang === 'bn' ? 'মোট আসল স্থিতি' : 'Principal outstanding', value: formatBDT(par.totalPrincipalOutstanding, lang) },
              { label: 'PAR > 0', value: `${par.par1}%` },
              { label: 'PAR > 30', value: `${par.par30}%` },
              { label: lang === 'bn' ? 'প্রয়োজনীয় সঞ্চিতি' : 'Provision required', value: formatBDT(par.totalProvisionRequired, lang) },
            ].map((k) => (
              <div key={k.label} className={`${card} p-4`}>
                <p className="text-xs text-[#5B6862]">{k.label}</p>
                <p className="font-mono-num mt-1 text-xl font-semibold text-[#18221E]">{k.value}</p>
              </div>
            ))}
          </div>

          <div className={`${card} overflow-x-auto`}>
            <table className="w-full min-w-[640px]">
              <thead className="border-b border-[#E7ECE6] bg-[#FAFBF9]">
                <tr>
                  <th className={th}>{lang === 'bn' ? 'মেয়াদোত্তীর্ণ' : 'Days past due'}</th>
                  <th className={th}>{lang === 'bn' ? 'শ্রেণী' : 'Classification'}</th>
                  <th className={`${th} text-right`}>{lang === 'bn' ? 'ঋণ' : 'Loans'}</th>
                  <th className={`${th} text-right`}>{lang === 'bn' ? 'আসল স্থিতি' : 'Principal'}</th>
                  <th className={`${th} text-right`}>%</th>
                  <th className={`${th} text-right`}>{lang === 'bn' ? 'সঞ্চিতি হার' : 'Rate'}</th>
                  <th className={`${th} text-right`}>{lang === 'bn' ? 'সঞ্চিতি' : 'Provision'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF1EC]">
                {par.buckets.map((b) => (
                  <tr key={b.key} className={b.loanCount === 0 ? 'text-[#9AA59F]' : ''}>
                    <td className={td}>{lang === 'bn' ? b.labelBn : b.label}</td>
                    <td className={td}>{b.classification}</td>
                    <td className={`${td} ${num}`}>{b.loanCount}</td>
                    <td className={`${td} ${num}`}>{formatBDT(b.principalOutstanding, lang)}</td>
                    <td className={`${td} ${num}`}>{b.share}%</td>
                    <td className={`${td} ${num}`}>{Math.round(b.provisionRate * 100)}%</td>
                    <td className={`${td} ${num}`}>{formatBDT(b.provisionRequired, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className={`${card} overflow-x-auto`}>
            <h3 className="border-b border-[#E7ECE6] px-4 py-3 text-sm font-semibold">
              {lang === 'bn' ? 'বকেয়া ঋণসমূহ' : 'Overdue loans'} ({par.loans.length})
            </h3>
            {par.loans.length === 0 ? (
              <p className="px-4 py-6 text-sm text-[#5B6862]">{lang === 'bn' ? 'কোনো বকেয়া ঋণ নেই।' : 'No overdue loans.'}</p>
            ) : (
              <table className="w-full min-w-[640px]">
                <thead className="bg-[#FAFBF9]">
                  <tr>
                    <th className={th}>{lang === 'bn' ? 'ঋণ' : 'Loan'}</th>
                    <th className={th}>{lang === 'bn' ? 'সদস্য' : 'Member'}</th>
                    <th className={th}>{lang === 'bn' ? 'কিস্তির তারিখ' : 'Due since'}</th>
                    <th className={`${th} text-right`}>{lang === 'bn' ? 'দিন' : 'Days'}</th>
                    <th className={`${th} text-right`}>{lang === 'bn' ? 'বকেয়া' : 'Arrears'}</th>
                    <th className={`${th} text-right`}>{lang === 'bn' ? 'আসল স্থিতি' : 'Principal'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EC]">
                  {par.loans.map((l) => (
                    <tr key={l.id}>
                      <td className={`${td} font-mono-num`}>{l.loanCode}</td>
                      <td className={td}>
                        {lang === 'bn' ? l.memberNameBn : l.memberName} <span className="text-xs text-[#5B6862]">{l.memberCode}</span>
                      </td>
                      <td className={td}>{formatDate(l.nextDueDate, lang)}</td>
                      <td className={`${td} ${num} font-semibold text-[#B93815]`}>{l.daysPastDue}</td>
                      <td className={`${td} ${num}`}>{formatBDT(l.arrears, lang)}</td>
                      <td className={`${td} ${num}`}>{formatBDT(l.principalOutstanding, lang)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="text-xs text-[#5B6862]">{par.note}</p>
        </>
      )}

      {tab === 'trial' && trial && (
        <div className={`${card} overflow-x-auto`}>
          <div className="flex items-center justify-between border-b border-[#E7ECE6] px-4 py-3">
            <h3 className="text-sm font-semibold">
              {lang === 'bn' ? 'রেওয়ামিল' : 'Trial Balance'} · {formatDate(trial.asOf, lang)}
            </h3>
            <BalancedBadge ok={trial.balanced} lang={lang} />
          </div>
          <table className="w-full min-w-[520px]">
            <thead className="bg-[#FAFBF9]">
              <tr>
                <th className={th}>{lang === 'bn' ? 'হিসাব' : 'Account'}</th>
                <th className={`${th} text-right`}>{lang === 'bn' ? 'ডেবিট' : 'Debit'}</th>
                <th className={`${th} text-right`}>{lang === 'bn' ? 'ক্রেডিট' : 'Credit'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {trial.rows.map((r) => (
                <tr key={r.code}>
                  <td className={td}>
                    <span className="font-mono-num mr-2 text-xs text-[#5B6862]">{r.code}</span>
                    {lang === 'bn' ? r.nameBn : r.name}
                  </td>
                  <td className={`${td} ${num}`}>{r.debit ? formatBDT(r.debit, lang) : '—'}</td>
                  <td className={`${td} ${num}`}>{r.credit ? formatBDT(r.credit, lang) : '—'}</td>
                </tr>
              ))}
              <tr className="bg-[#FAFBF9] font-semibold">
                <td className={td}>{lang === 'bn' ? 'মোট' : 'Total'}</td>
                <td className={`${td} ${num}`}>{formatBDT(trial.totalDebit, lang)}</td>
                <td className={`${td} ${num}`}>{formatBDT(trial.totalCredit, lang)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {tab === 'income' && income && (
        <div className={`${card} space-y-5 p-5`}>
          <h3 className="text-sm font-semibold">
            {lang === 'bn' ? 'আয়-ব্যয় বিবরণী' : 'Income Statement'} · {formatDate(income.from, lang)} – {formatDate(income.to, lang)}
          </h3>
          <LinesTable title={lang === 'bn' ? 'আয়' : 'Income'} lines={income.income} total={income.totalIncome} lang={lang} />
          <LinesTable title={lang === 'bn' ? 'ব্যয়' : 'Expenses'} lines={income.expenses} total={income.totalExpenses} lang={lang} />
          <div className="flex items-center justify-between rounded-lg bg-[#FAFBF9] px-4 py-3 font-semibold">
            <span>{lang === 'bn' ? 'নিট উদ্বৃত্ত / (ঘাটতি)' : 'Net surplus / (deficit)'}</span>
            <span className={`font-mono-num ${income.netSurplus < 0 ? 'text-[#B93815]' : 'text-[#0F5E48]'}`}>{formatBDT(income.netSurplus, lang)}</span>
          </div>
        </div>
      )}

      {tab === 'mis' && mis && (
        <div className={`${card} overflow-hidden`}>
          <div className="border-b border-[#E7ECE6] p-4">
            <h3 className="text-sm font-semibold">
              {lang === 'bn' ? 'MIS প্রতিবেদন' : 'MIS report'} · {formatDate(mis.from, lang)} – {formatDate(mis.to, lang)}
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-[#FAFBF9]">
                <tr>
                  <th className={th}>{lang === 'bn' ? 'সূচক' : 'Indicator'}</th>
                  {mis.rows.map((r) => (
                    <th key={r.branch} className={`${th} text-right`}>
                      {lang === 'bn' ? r.branchBn : r.branch}
                    </th>
                  ))}
                  {mis.total && <th className={`${th} text-right`}>{lang === 'bn' ? 'মোট' : 'Total'}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF1EC]">
                {MIS_INDICATORS.map((ind) => (
                  <tr key={ind.key}>
                    <td className={`${td} text-[#5B6862]`}>{lang === 'bn' ? ind.bn : ind.en}</td>
                    {mis.rows.map((r) => (
                      <td key={r.branch} className={`${td} ${num}`}>
                        {formatMis(r[ind.key], ind.fmt, lang)}
                      </td>
                    ))}
                    {mis.total && <td className={`${td} ${num} font-semibold`}>{formatMis(mis.total[ind.key], ind.fmt, lang)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {mis.notes && (
            <ul className="space-y-0.5 border-t border-[#E7ECE6] p-4 text-[11px] text-[#5B6862]">
              {mis.notes.map((n) => (
                <li key={n}>• {n}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === 'balance' && balance && (
        <div className={`${card} p-5`}>
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold">
              {lang === 'bn' ? 'স্থিতিপত্র' : 'Balance Sheet'} · {formatDate(balance.asOf, lang)}
            </h3>
            <BalancedBadge ok={balance.balanced} lang={lang} />
          </div>
          <div className="grid gap-6 md:grid-cols-2">
            <LinesTable title={lang === 'bn' ? 'সম্পদ' : 'Assets'} lines={balance.assets} total={balance.totalAssets} lang={lang} />
            <div className="space-y-5">
              <LinesTable title={lang === 'bn' ? 'দায়' : 'Liabilities'} lines={balance.liabilities} total={balance.totalLiabilities} lang={lang} />
              <LinesTable title={lang === 'bn' ? 'মূলধন ও উদ্বৃত্ত' : 'Equity & surplus'} lines={balance.equity} total={balance.totalEquity} lang={lang} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
