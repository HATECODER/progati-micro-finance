import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import type { MemberPassbook, PassbookLoan } from '../../shared/types.ts';
import { api } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

const STATUS_BN: Record<string, string> = { PAID: 'পরিশোধিত', PARTIAL: 'আংশিক', DUE: 'বাকি', OVERDUE: 'বকেয়া' };
const STATUS_EN: Record<string, string> = { PAID: 'Paid', PARTIAL: 'Part paid', DUE: 'Due', OVERDUE: 'Overdue' };
const LOAN_STATUS: Record<string, [string, string]> = {
  ACTIVE: ['Running', 'চলমান'],
  OVERDUE: ['Overdue', 'মেয়াদোত্তীর্ণ'],
  COMPLETED: ['Fully repaid', 'সম্পূর্ণ পরিশোধিত'],
  CANCELLED: ['Cancelled', 'বাতিল'],
};

/** Taka with a real minus sign for the rows that cancel an earlier entry. */
const money = (amount: number, lang: Lang) => (amount < 0 ? `−${formatBDT(-amount, lang)}` : formatBDT(amount, lang));

/**
 * One member's passbook: savings history, each loan's schedule and every payment, printed or saved as
 * PDF with the browser's print dialog. Rendered outside the app root so it can print across pages.
 */
export function PassbookModal({ memberId, lang, onClose }: { memberId: string; lang: Lang; onClose: () => void }) {
  const [data, setData] = useState<MemberPassbook | null>(null);
  const [error, setError] = useState('');
  const bn = lang === 'bn';

  useEffect(() => {
    let active = true;
    api
      .getMemberPassbook(memberId)
      .then((d) => active && setData(d))
      .catch((e) => active && setError(e instanceof Error ? e.message : 'Failed to load passbook'));
    return () => {
      active = false;
    };
  }, [memberId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="passbook-root fixed inset-0 z-50 overflow-y-auto bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="passbook-sheet mx-auto w-full max-w-4xl rounded-xl border border-[#DCE2DA] bg-white shadow-xl">
        <div className="no-print sticky top-0 z-10 flex items-center justify-between rounded-t-xl border-b border-[#E7ECE6] bg-white px-5 py-3">
          <h3 className="text-base font-semibold text-[#18221E]">{bn ? 'সদস্যের পাসবই' : 'Member passbook'}</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!data}
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B4A38] disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              {bn ? 'প্রিন্ট / PDF' : 'Print / PDF'}
            </button>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {error && <p className="px-5 py-4 text-sm text-[#B93815]">{error}</p>}
        {!data && !error && <p className="px-5 py-6 text-sm text-[#5B6862]">{bn ? 'লোড হচ্ছে...' : 'Loading...'}</p>}
        {data && <Passbook p={data} lang={lang} />}
      </div>
    </div>,
    document.body,
  );
}

function Passbook({ p, lang }: { p: MemberPassbook; lang: Lang }) {
  const bn = lang === 'bn';
  const m = p.member;
  const field = (label: string, value: string) => (
    <div className="flex gap-2">
      <span className="w-28 shrink-0 text-[#5B6862]">{label}</span>
      <span className="text-[#18221E]">{value}</span>
    </div>
  );

  return (
    <div className="print-area space-y-5 p-5 text-sm text-[#18221E]">
      <header className="border-b border-[#E7ECE6] pb-3 text-center">
        <p className="text-lg font-bold text-[#0F5E48]">{bn ? p.org.nameBn : p.org.name}</p>
        <p className="text-xs text-[#5B6862]">{p.org.address}</p>
        <p className="text-xs text-[#5B6862]">
          {bn ? 'নিবন্ধন' : 'Reg.'}: {p.org.registrationNo} · {p.org.phone}
        </p>
        <p className="mt-2 text-sm font-semibold tracking-wide">
          {bn ? 'সদস্যের পাসবই / হিসাব বিবরণী' : 'Member passbook / statement'}
          <span className="ml-2 font-normal text-[#5B6862]">
            ({bn ? 'তারিখ' : 'as of'} {formatDate(p.asOf, lang)})
          </span>
        </p>
      </header>

      <section className="grid gap-x-8 gap-y-1 text-xs sm:grid-cols-2 print:grid-cols-2">
        {field(bn ? 'সদস্য' : 'Member', `${m.memberCode} · ${bn ? m.fullNameBn : m.fullName}`)}
        {field(bn ? 'পিতা / স্বামী' : 'Guardian', m.guardianName)}
        {field(bn ? 'সমিতি' : 'Samity', bn ? m.samityNameBn : m.samityName)}
        {field(bn ? 'শাখা' : 'Branch', bn ? m.branchNameBn : m.branchName)}
        {field(bn ? 'মোবাইল' : 'Phone', m.phone)}
        {field('NID', m.nid)}
        {field(bn ? 'ঠিকানা' : 'Address', m.address)}
        {field(bn ? 'ভর্তির তারিখ' : 'Joined', formatDate(m.joinedAt, lang))}
      </section>

      <section className="grid grid-cols-3 gap-3 rounded-lg bg-[#F5F8F4] p-3 text-xs">
        <Stat label={bn ? 'সঞ্চয় স্থিতি' : 'Savings balance'} value={formatBDT(p.savings.balance, lang)} />
        <Stat
          label={bn ? 'মোট ঋণ বকেয়া' : 'Loan outstanding'}
          value={formatBDT(p.loans.reduce((a, l) => a + l.loan.outstandingAmount, 0), lang)}
        />
        <Stat
          label={bn ? 'মেয়াদোত্তীর্ণ কিস্তি' : 'Arrears'}
          value={formatBDT(p.loans.reduce((a, l) => a + l.arrears, 0), lang)}
          warn={p.loans.some((l) => l.arrears > 0)}
        />
      </section>

      <section>
        <h4 className="mb-1.5 text-sm font-semibold">{bn ? 'সঞ্চয় হিসাব' : 'Savings'}</h4>
        {p.savings.transactions.length === 0 && p.savings.openingBalance === 0 ? (
          <p className="text-xs text-[#5B6862]">{bn ? 'কোনো লেনদেন নেই।' : 'No savings transactions.'}</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#DCE2DA] text-left text-[#5B6862]">
                <th className="py-1 pr-2 font-medium">{bn ? 'তারিখ' : 'Date'}</th>
                <th className="py-1 pr-2 font-medium">{bn ? 'রশিদ নং' : 'Receipt'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'জমা' : 'Deposit'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'উত্তোলন' : 'Withdrawal'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'স্থিতি' : 'Balance'}</th>
                <th className="py-1 font-medium">{bn ? 'গ্রহণকারী / মন্তব্য' : 'By / note'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {p.savings.openingBalance !== 0 && (
                <tr>
                  <td className="py-1 pr-2 text-[#5B6862]" colSpan={4}>
                    {bn ? 'প্রারম্ভিক স্থিতি (আগের রেকর্ড থেকে)' : 'Opening balance (from earlier records)'}
                  </td>
                  <td className="font-mono-num py-1 pr-2 text-right font-medium">{formatBDT(p.savings.openingBalance, lang)}</td>
                  <td />
                </tr>
              )}
              {p.savings.transactions.map((t) => (
                <tr key={t.receiptNo} className="break-inside-avoid">
                  <td className="py-1 pr-2 whitespace-nowrap">{formatDate(t.date, lang)}</td>
                  <td className="font-mono-num py-1 pr-2">{t.receiptNo}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{t.type === 'DEPOSIT' ? money(t.amount, lang) : ''}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{t.type === 'WITHDRAWAL' ? money(t.amount, lang) : ''}</td>
                  <td className="font-mono-num py-1 pr-2 text-right font-medium">{formatBDT(t.balanceAfter, lang)}</td>
                  <td className="py-1 text-[#5B6862]">
                    {t.recordedBy}
                    <Cancellation reversedBy={t.reversedBy} reversalOf={t.reversalOf} lang={lang} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-[#DCE2DA] font-semibold">
                <td className="py-1 pr-2" colSpan={2}>
                  {bn ? 'মোট' : 'Total'}
                </td>
                <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(p.savings.totalDeposits, lang)}</td>
                <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(p.savings.totalWithdrawals, lang)}</td>
                <td className="font-mono-num py-1 pr-2 text-right">{formatBDT(p.savings.balance, lang)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        )}
      </section>

      {p.loans.length === 0 ? (
        <section>
          <h4 className="mb-1.5 text-sm font-semibold">{bn ? 'ঋণ' : 'Loans'}</h4>
          <p className="text-xs text-[#5B6862]">{bn ? 'কোনো ঋণ নেই।' : 'No loans.'}</p>
        </section>
      ) : (
        p.loans.map((l) => <LoanSection key={l.loan.id} l={l} lang={lang} />)
      )}

      <footer className="grid grid-cols-3 gap-6 pt-10 text-center text-xs text-[#5B6862]">
        <span className="border-t border-[#9AA7A0] pt-1">{bn ? 'সদস্যের স্বাক্ষর' : "Member's signature"}</span>
        <span className="border-t border-[#9AA7A0] pt-1">{bn ? 'মাঠকর্মীর স্বাক্ষর' : 'Field officer'}</span>
        <span className="border-t border-[#9AA7A0] pt-1">{bn ? 'শাখা ব্যবস্থাপক' : 'Branch manager'}</span>
      </footer>
    </div>
  );
}

function LoanSection({ l, lang }: { l: PassbookLoan; lang: Lang }) {
  const bn = lang === 'bn';
  const loan = l.loan;
  const [statusEn, statusBn] = LOAN_STATUS[loan.status] ?? [loan.status, loan.status];
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#DCE2DA] pb-1">
        <h4 className="text-sm font-semibold">
          {bn ? 'ঋণ' : 'Loan'} {loan.loanCode} · {loan.productName}
        </h4>
        <span className="text-xs font-medium">
          {loan.opening && <span className="mr-2 font-normal text-[#5B6862]">{bn ? 'কাগজের খাতা থেকে আনা' : 'From paper records'} ·</span>}
          {bn ? statusBn : statusEn}
        </span>
      </div>
      {l.cancelled && (
        <p className="rounded border-2 border-[#B93815] px-2 py-1 text-xs font-bold text-[#B93815]">
          {bn ? 'বিতরণ বাতিল' : 'DISBURSEMENT CANCELLED'} · {l.cancelled.reversalNo} · {formatDate(l.cancelled.date, lang)}
          <span className="block font-normal">{l.cancelled.reason}</span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-x-6 gap-y-0.5 text-xs sm:grid-cols-4 print:grid-cols-4">
        <Kv k={bn ? 'বিতরণ' : 'Disbursed'} v={`${formatBDT(loan.principalAmount, lang)} · ${formatDate(loan.disbursedAt, lang)}`} />
        <Kv k={bn ? 'সার্ভিস চার্জ' : 'Service charge'} v={`${formatBDT(loan.serviceCharge, lang)} (${loan.interestRate}%)`} />
        <Kv k={bn ? 'মোট পরিশোধযোগ্য' : 'Total payable'} v={formatBDT(loan.totalPayable, lang)} />
        <Kv
          k={bn ? 'কিস্তি' : 'Installments'}
          v={`${loan.installmentCount} × ${formatBDT(loan.installmentAmount, lang)} ${bn ? (loan.frequency === 'WEEKLY' ? 'সাপ্তাহিক' : 'মাসিক') : loan.frequency.toLowerCase()}`}
        />
        <Kv k={bn ? 'পরিশোধিত' : 'Paid'} v={formatBDT(loan.paidAmount, lang)} />
        <Kv k={bn ? 'অবশিষ্ট' : 'Outstanding'} v={formatBDT(loan.outstandingAmount, lang)} />
        <Kv k={bn ? 'মেয়াদোত্তীর্ণ' : 'Arrears'} v={formatBDT(l.arrears, lang)} warn={l.arrears > 0} />
        <Kv k={bn ? 'উদ্দেশ্য' : 'Purpose'} v={loan.purpose} />
      </div>

      {!l.cancelled && l.installments.length > 0 && (
        <div>
          <p className="mt-2 mb-1 text-xs font-semibold text-[#5B6862]">{bn ? 'কিস্তির সময়সূচি' : 'Repayment schedule'}</p>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#DCE2DA] text-left text-[#5B6862]">
                <th className="py-1 pr-2 font-medium">#</th>
                <th className="py-1 pr-2 font-medium">{bn ? 'নির্ধারিত তারিখ' : 'Due date'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'কিস্তি' : 'Due'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'পরিশোধ' : 'Paid'}</th>
                <th className="py-1 pr-2 font-medium">{bn ? 'পরিশোধের তারিখ' : 'Paid on'}</th>
                <th className="py-1 text-right font-medium">{bn ? 'অবস্থা' : 'Status'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {l.installments.map((i) => (
                <tr key={i.installmentNo} className="break-inside-avoid">
                  <td className="font-mono-num py-0.5 pr-2 text-[#5B6862]">{i.installmentNo}</td>
                  <td className="py-0.5 pr-2 whitespace-nowrap">{formatDate(i.dueDate, lang)}</td>
                  <td className="font-mono-num py-0.5 pr-2 text-right">{formatBDT(i.totalDue, lang)}</td>
                  <td className="font-mono-num py-0.5 pr-2 text-right">{i.totalPaid ? formatBDT(i.totalPaid, lang) : ''}</td>
                  <td className="py-0.5 pr-2 whitespace-nowrap">{i.paidAt ? formatDate(i.paidAt, lang) : ''}</td>
                  <td className={`py-0.5 text-right ${i.status === 'OVERDUE' ? 'font-semibold text-[#B93815]' : ''}`}>
                    {bn ? STATUS_BN[i.status] : STATUS_EN[i.status]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div>
        <p className="mt-2 mb-1 text-xs font-semibold text-[#5B6862]">{bn ? 'পরিশোধের বিবরণ' : 'Payments received'}</p>
        {l.payments.length === 0 && l.paidBeforeRecords === 0 ? (
          <p className="text-xs text-[#5B6862]">{bn ? 'এখনো কোনো পরিশোধ নেই।' : 'No payments yet.'}</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-[#DCE2DA] text-left text-[#5B6862]">
                <th className="py-1 pr-2 font-medium">{bn ? 'তারিখ' : 'Date'}</th>
                <th className="py-1 pr-2 font-medium">{bn ? 'রশিদ নং' : 'Receipt'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'টাকা' : 'Amount'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'আসল' : 'Principal'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'সার্ভিস চার্জ' : 'Charge'}</th>
                <th className="py-1 pr-2 text-right font-medium">{bn ? 'অবশিষ্ট' : 'Outstanding'}</th>
                <th className="py-1 font-medium">{bn ? 'আদায়কারী' : 'Collected by'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1EC]">
              {l.paidBeforeRecords !== 0 && (
                <tr>
                  <td className="py-1 pr-2 text-[#5B6862]" colSpan={2}>
                    {bn ? 'আগের রেকর্ড অনুযায়ী পরিশোধিত' : 'Paid before (earlier records)'}
                  </td>
                  <td className="font-mono-num py-1 pr-2 text-right font-medium">{money(l.paidBeforeRecords, lang)}</td>
                  <td colSpan={4} />
                </tr>
              )}
              {l.payments.map((x) => (
                <tr key={x.receiptNo} className="break-inside-avoid">
                  <td className="py-1 pr-2 whitespace-nowrap">{formatDate(x.date, lang)}</td>
                  <td className="font-mono-num py-1 pr-2">{x.receiptNo}</td>
                  <td className="font-mono-num py-1 pr-2 text-right font-medium">{money(x.amount, lang)}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{money(x.principalPortion, lang)}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{money(x.serviceChargePortion, lang)}</td>
                  <td className="font-mono-num py-1 pr-2 text-right">{x.outstandingAfter === null ? '' : formatBDT(x.outstandingAfter, lang)}</td>
                  <td className="py-1 text-[#5B6862]">
                    {x.collectedBy}
                    <Cancellation reversedBy={x.reversedBy} reversalOf={x.reversalOf} lang={lang} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function Cancellation({ reversedBy, reversalOf, lang }: { reversedBy?: string; reversalOf?: string; lang: Lang }) {
  const bn = lang === 'bn';
  if (reversedBy) return <span className="ml-1 font-semibold text-[#B93815]">· {bn ? 'বাতিল' : 'cancelled'} ({reversedBy})</span>;
  if (reversalOf) return <span className="ml-1 font-semibold text-[#B93815]">· {bn ? 'বাতিল করে' : 'cancels'} {reversalOf}</span>;
  return null;
}

function Stat({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) {
  return (
    <div>
      <p className="text-[#5B6862]">{label}</p>
      <p className={`font-mono-num text-base font-semibold ${warn ? 'text-[#B93815]' : 'text-[#18221E]'}`}>{value}</p>
    </div>
  );
}

function Kv({ k, v, warn = false }: { k: string; v: string; warn?: boolean }) {
  return (
    <div>
      <span className="text-[#5B6862]">{k}: </span>
      <span className={warn ? 'font-semibold text-[#B93815]' : ''}>{v}</span>
    </div>
  );
}
