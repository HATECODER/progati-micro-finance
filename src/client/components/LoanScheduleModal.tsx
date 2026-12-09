import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { LoanSchedule } from '../../shared/types.ts';
import { api } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

const STATUS_STYLE: Record<string, string> = {
  PAID: 'bg-[#EAF4F0] text-[#0F5E48]',
  PARTIAL: 'bg-[#FFF4DB] text-[#8A5A00]',
  DUE: 'bg-[#F0F3EE] text-[#5B6862]',
  OVERDUE: 'bg-[#FDECE7] text-[#B93815]',
};

const STATUS_BN: Record<string, string> = { PAID: 'পরিশোধিত', PARTIAL: 'আংশিক', DUE: 'বাকি', OVERDUE: 'বকেয়া' };

export function LoanScheduleModal({ loanId, lang, onClose }: { loanId: string; lang: Lang; onClose: () => void }) {
  const [data, setData] = useState<LoanSchedule | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getLoanSchedule(loanId)
      .then((d) => active && setData(d))
      .catch((e) => active && setError(e instanceof Error ? e.message : 'Failed to load schedule'));
    return () => {
      active = false;
    };
  }, [loanId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-[#DCE2DA] bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-[#E7ECE6] px-5 py-4">
          <div>
            <h3 className="text-lg font-semibold text-[#18221E]">{lang === 'bn' ? 'কিস্তির সময়সূচি' : 'Repayment schedule'}</h3>
            {data && (
              <p className="font-mono-num text-xs text-[#5B6862]">
                {data.loan.loanCode} · {formatBDT(data.loan.totalPayable, lang)} · {data.loan.installmentCount}{' '}
                {lang === 'bn' ? 'কিস্তি' : 'installments'}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-[#5B6862] hover:bg-[#F0F3EE]">
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && <p className="px-5 py-4 text-sm text-[#B93815]">{error}</p>}
        {!data && !error && <p className="px-5 py-6 text-sm text-[#5B6862]">…</p>}

        {data && (
          <>
            <div className="grid grid-cols-3 gap-3 border-b border-[#E7ECE6] px-5 py-3 text-xs">
              <div>
                <p className="text-[#5B6862]">{lang === 'bn' ? 'পরিশোধিত' : 'Paid'}</p>
                <p className="font-mono-num text-sm font-semibold">{formatBDT(data.loan.paidAmount, lang)}</p>
              </div>
              <div>
                <p className="text-[#5B6862]">{lang === 'bn' ? 'বকেয়া (মেয়াদোত্তীর্ণ)' : 'Arrears'}</p>
                <p className={`font-mono-num text-sm font-semibold ${data.summary.arrears > 0 ? 'text-[#B93815]' : ''}`}>
                  {formatBDT(data.summary.arrears, lang)}
                  {data.summary.daysPastDue > 0 && <span className="ml-1 font-normal">({data.summary.daysPastDue}d)</span>}
                </p>
              </div>
              <div>
                <p className="text-[#5B6862]">{lang === 'bn' ? 'অবশিষ্ট' : 'Outstanding'}</p>
                <p className="font-mono-num text-sm font-semibold">{formatBDT(data.loan.outstandingAmount, lang)}</p>
              </div>
            </div>
            <div className="overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-[#FAFBF9] text-xs text-[#5B6862]">
                  <tr>
                    <th className="px-4 py-2 text-left">#</th>
                    <th className="px-4 py-2 text-left">{lang === 'bn' ? 'তারিখ' : 'Due date'}</th>
                    <th className="px-4 py-2 text-right">{lang === 'bn' ? 'আসল' : 'Principal'}</th>
                    <th className="px-4 py-2 text-right">{lang === 'bn' ? 'সার্ভিস চার্জ' : 'Charge'}</th>
                    <th className="px-4 py-2 text-right">{lang === 'bn' ? 'পরিশোধ' : 'Paid'}</th>
                    <th className="px-4 py-2 text-right">{lang === 'bn' ? 'অবস্থা' : 'Status'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EEF1EC]">
                  {data.installments.map((i) => (
                    <tr key={i.installmentNo}>
                      <td className="font-mono-num px-4 py-2 text-[#5B6862]">{i.installmentNo}</td>
                      <td className="px-4 py-2">{formatDate(i.dueDate, lang)}</td>
                      <td className="font-mono-num px-4 py-2 text-right">{formatBDT(i.principalDue, lang)}</td>
                      <td className="font-mono-num px-4 py-2 text-right">{formatBDT(i.serviceChargeDue, lang)}</td>
                      <td className="font-mono-num px-4 py-2 text-right">
                        {formatBDT(i.totalPaid, lang)} <span className="text-xs text-[#9AA59F]">/ {formatBDT(i.totalDue, lang)}</span>
                      </td>
                      <td className="px-4 py-2 text-right">
                        <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[i.status]}`}>
                          {lang === 'bn' ? STATUS_BN[i.status] : i.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
