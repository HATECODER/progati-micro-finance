import { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { api, type Receipt } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

interface ReceiptModalProps {
  /** One receipt, or several (e.g. a whole collection sheet) printed one after another. */
  receiptNos: string[];
  lang: Lang;
  onClose: () => void;
}

/**
 * Printable money receipt. Bangla text is rendered by the browser (which shapes conjuncts
 * correctly) and printed or saved as PDF with the browser's print dialog.
 */
export function ReceiptModal({ receiptNos, lang, onClose }: ReceiptModalProps) {
  const [receipts, setReceipts] = useState<Receipt[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all(receiptNos.map((no) => api.getReceipt(no)))
      .then((r) => !cancelled && setReceipts(r))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load receipt'));
    return () => {
      cancelled = true;
    };
  }, [receiptNos]);

  return (
    <div className="no-print-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-xl border border-[#DCE2DA] bg-white p-5 shadow-xl">
        <div className="no-print mb-3 flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#18221E]">
            {lang === 'bn' ? 'টাকা প্রাপ্তির রশিদ' : 'Money Receipt'}
            {receiptNos.length > 1 && ` (${receiptNos.length})`}
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!receipts}
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F5E48] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0B4A38] disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              {lang === 'bn' ? 'প্রিন্ট / PDF' : 'Print / PDF'}
            </button>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {error && <p className="text-sm text-[#B93815]">{error}</p>}
        {!receipts && !error && <p className="text-sm text-[#5B6862]">{lang === 'bn' ? 'লোড হচ্ছে...' : 'Loading...'}</p>}

        <div className="print-area space-y-4">
          {receipts?.map((r) => <ReceiptSlip key={r.receiptNo} r={r} lang={lang} />)}
        </div>
      </div>
    </div>
  );
}

function ReceiptSlip({ r, lang }: { r: Receipt; lang: Lang }) {
  const bn = lang === 'bn';
  const row = (label: string, value: string, strong = false) => (
    <div className="flex justify-between gap-3 py-0.5">
      <span className="text-[#5B6862]">{label}</span>
      <span className={`font-mono-num text-right ${strong ? 'font-semibold text-[#18221E]' : 'text-[#18221E]'}`}>{value}</span>
    </div>
  );
  const kindLabel =
    r.kind === 'LOAN'
      ? bn ? 'ঋণের কিস্তি আদায়' : 'Loan installment'
      : r.savings?.type === 'WITHDRAWAL'
        ? bn ? 'সঞ্চয় উত্তোলন' : 'Savings withdrawal'
        : bn ? 'সঞ্চয় জমা' : 'Savings deposit';

  return (
    <section className="receipt-slip break-inside-avoid rounded-lg border border-dashed border-[#9AA7A0] p-4 text-sm">
      <header className="mb-2 border-b border-[#E7ECE6] pb-2 text-center">
        <p className="text-base font-bold text-[#0F5E48]">{bn ? r.org.nameBn : r.org.name}</p>
        <p className="text-[11px] text-[#5B6862]">{r.org.address}</p>
        <p className="text-[11px] text-[#5B6862]">
          {bn ? 'নিবন্ধন' : 'Reg.'}: {r.org.registrationNo} · {r.org.phone}
        </p>
        <p className="mt-1.5 text-xs font-semibold tracking-wide text-[#18221E]">{kindLabel}</p>
      </header>
      {r.reversal && (
        // Printed too: a reprint of a cancelled receipt must never pass as proof of payment.
        <p className="mb-2 rounded border-2 border-[#B93815] px-2 py-1 text-center text-xs font-bold text-[#B93815]">
          {bn ? 'বাতিলকৃত' : 'CANCELLED'} · {r.reversal.reversalNo} · {formatDate(r.reversal.date, lang)}
          <span className="block font-normal">{r.reversal.reason}</span>
        </p>
      )}
      {row(bn ? 'রশিদ নং' : 'Receipt No', r.receiptNo, true)}
      {row(bn ? 'তারিখ' : 'Date', formatDate(r.date, lang))}
      {r.member && row(bn ? 'সদস্য' : 'Member', `${r.member.memberCode} · ${bn ? r.member.fullNameBn : r.member.fullName}`)}
      {r.member && row(bn ? 'সমিতি' : 'Samity', bn ? r.member.samityNameBn : r.member.samityName)}
      {r.loan && (
        <>
          {row(bn ? 'ঋণ' : 'Loan', `${r.loan.loanCode} · ${r.loan.productName}`)}
          {row(bn ? 'কিস্তি নং' : 'Installment', `#${r.loan.installmentNo}`)}
          {row(bn ? 'আসল' : 'Principal', formatBDT(r.loan.principalPortion, lang))}
          {row(bn ? 'সার্ভিস চার্জ' : 'Service charge', formatBDT(r.loan.serviceChargePortion, lang))}
        </>
      )}
      <div className="my-1.5 border-t border-[#E7ECE6]" />
      {row(bn ? 'মোট টাকা' : 'Amount', formatBDT(r.amount, lang), true)}
      {r.loan && row(bn ? 'অবশিষ্ট ঋণ' : 'Loan outstanding', formatBDT(r.loan.outstandingAfter, lang))}
      {r.savings && row(bn ? 'সঞ্চয় স্থিতি' : 'Savings balance', formatBDT(r.savings.balanceAfter, lang))}
      <footer className="mt-4 flex justify-between text-[11px] text-[#5B6862]">
        <span>
          {bn ? 'আদায়কারী' : 'Received by'}: {r.collectedBy}
        </span>
        <span className="border-t border-[#9AA7A0] px-4 pt-0.5">{bn ? 'স্বাক্ষর' : 'Signature'}</span>
      </footer>
    </section>
  );
}
