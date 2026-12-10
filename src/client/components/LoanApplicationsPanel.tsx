import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardCheck, Clock, XCircle } from 'lucide-react';
import type { AuthUser, LoanApplication, LoanApplicationStatus } from '../../shared/types.ts';
import { api, newIdempotencyKey } from '../api.ts';
import { formatBDT, formatDate, type Lang } from '../i18n.ts';

const STATUS_LABEL: Record<LoanApplicationStatus, { bn: string; en: string; cls: string }> = {
  PENDING: { bn: 'অনুমোদনের অপেক্ষায়', en: 'Awaiting approval', cls: 'bg-[#FFF4E0] text-[#8A5A00]' },
  APPROVED: { bn: 'অনুমোদিত, বিতরণ বাকি', en: 'Approved, to disburse', cls: 'bg-[#EAF4F0] text-[#0F5E48]' },
  REJECTED: { bn: 'প্রত্যাখ্যাত', en: 'Rejected', cls: 'bg-[#FBEAE5] text-[#B93815]' },
  CANCELLED: { bn: 'বাতিল', en: 'Cancelled', cls: 'bg-[#F1F1EF] text-[#5B6862]' },
  DISBURSED: { bn: 'বিতরণ হয়েছে', en: 'Disbursed', cls: 'bg-[#F1F1EF] text-[#5B6862]' },
};

interface LoanApplicationsPanelProps {
  lang: Lang;
  user: AuthUser;
  /** Bump to reload (e.g. after a new application is submitted). */
  reloadSignal: number;
  onDisbursed: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function LoanApplicationsPanel({ lang, user, reloadSignal, onDisbursed, onNotify }: LoanApplicationsPanelProps) {
  const bn = lang === 'bn';
  const isApprover = user.role === 'ADMIN' || user.role === 'BRANCH_MANAGER';
  const [apps, setApps] = useState<LoanApplication[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // One idempotency key per application, kept across retries until a disbursement succeeds.
  const disburseKeys = useRef(new Map<string, string>());

  const load = useCallback(async () => {
    try {
      setApps((await api.listLoanApplications()).applications);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load loan applications', true);
    }
  }, [onNotify]);

  useEffect(() => {
    void load();
  }, [load, reloadSignal]);

  async function run(id: string, fn: () => Promise<string | void>) {
    setBusyId(id);
    try {
      const msg = await fn();
      if (msg) onNotify(msg);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Request failed', true);
    } finally {
      setBusyId(null);
      await load();
    }
  }

  const approve = (a: LoanApplication) =>
    run(a.id, async () => {
      const note = window.prompt(bn ? 'অনুমোদনের মন্তব্য (ঐচ্ছিক):' : 'Approval note (optional):') ?? undefined;
      if (note === undefined) return;
      const res = await api.approveLoanApplication(a.id, note || undefined);
      return (bn ? `${a.applicationNo} অনুমোদিত।` : `${a.applicationNo} approved.`) + (res.warnings.length ? ` ⚠ ${res.warnings.join(' ')}` : '');
    });

  const reject = (a: LoanApplication) =>
    run(a.id, async () => {
      const note = window.prompt(bn ? 'প্রত্যাখ্যানের কারণ:' : 'Reason for rejecting:');
      if (!note) return;
      await api.rejectLoanApplication(a.id, note);
      return bn ? `${a.applicationNo} প্রত্যাখ্যাত।` : `${a.applicationNo} rejected.`;
    });

  const cancel = (a: LoanApplication) =>
    run(a.id, async () => {
      if (!window.confirm(bn ? `${a.applicationNo} বাতিল করবেন?` : `Cancel ${a.applicationNo}?`)) return;
      await api.cancelLoanApplication(a.id);
      return bn ? 'আবেদন বাতিল হয়েছে।' : 'Application cancelled.';
    });

  const disburse = (a: LoanApplication) =>
    run(a.id, async () => {
      const question = bn
        ? `${a.memberNameBn} কে ${formatBDT(a.principalAmount, lang)} বিতরণ করবেন? এটি নগদ বই ও খতিয়ানে পোস্ট হবে।`
        : `Disburse ${formatBDT(a.principalAmount, lang)} to ${a.memberName}? This posts to the cash book and journal.`;
      if (!window.confirm(question)) return;
      let key = disburseKeys.current.get(a.id);
      if (!key) {
        key = newIdempotencyKey();
        disburseKeys.current.set(a.id, key);
      }
      const res = await api.disburseLoanApplication(a.id, key);
      disburseKeys.current.delete(a.id);
      await onDisbursed();
      return (bn ? `ঋণ ${res.loan.loanCode} বিতরণ হয়েছে।` : `Loan ${res.loan.loanCode} disbursed.`) + (res.warnings.length ? ` ⚠ ${res.warnings.join(' ')}` : '');
    });

  const open = apps.filter((a) => a.status === 'PENDING' || a.status === 'APPROVED');
  const history = apps.filter((a) => a.status !== 'PENDING' && a.status !== 'APPROVED').slice(0, 20);
  const shown = showHistory ? [...open, ...history] : open;
  const awaitingMe = open.filter((a) => a.status === 'PENDING' && isApprover && a.appliedById !== user.id).length;

  const btn = 'rounded-md border border-[#DCE2DA] px-2.5 py-1 text-xs font-semibold hover:bg-[#FAFBF9] disabled:opacity-50';

  return (
    <div className="rounded-xl border border-[#DCE2DA] bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7ECE6] px-4 py-3">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-[#0F5E48]" />
          <h3 className="text-sm font-semibold text-[#18221E]">{bn ? 'ঋণ আবেদন' : 'Loan applications'}</h3>
          <span className="rounded-full bg-[#F1F1EF] px-2 py-0.5 text-xs font-semibold text-[#5B6862]">{open.length}</span>
          {awaitingMe > 0 && (
            <span className="rounded-full bg-[#FFF4E0] px-2 py-0.5 text-xs font-semibold text-[#8A5A00]">
              {bn ? `${awaitingMe}টি আপনার অনুমোদনের অপেক্ষায়` : `${awaitingMe} awaiting your approval`}
            </span>
          )}
        </div>
        <button type="button" onClick={() => setShowHistory((v) => !v)} className="text-xs font-semibold text-[#0F5E48] hover:underline">
          {showHistory ? (bn ? 'শুধু চলমান' : 'Open only') : bn ? 'ইতিহাসসহ দেখুন' : 'Show history'}
        </button>
      </div>

      {shown.length === 0 ? (
        <p className="px-4 py-5 text-center text-sm text-[#5B6862]">{bn ? 'কোনো চলমান আবেদন নেই।' : 'No open applications.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-[#FAFBF9] text-xs text-[#5B6862]">
              <tr>
                <th className="px-4 py-2 font-medium">{bn ? 'আবেদন ও সদস্য' : 'Application & member'}</th>
                <th className="px-4 py-2 font-medium">{bn ? 'শর্ত' : 'Terms'}</th>
                <th className="px-4 py-2 font-medium">{bn ? 'আবেদনকারী / সিদ্ধান্ত' : 'Applied by / decision'}</th>
                <th className="px-4 py-2 font-medium">{bn ? 'অবস্থা' : 'Status'}</th>
                <th className="px-4 py-2 text-right font-medium">{bn ? 'কার্যক্রম' : 'Actions'}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F3EE]">
              {shown.map((a) => {
                const mine = a.appliedById === user.id;
                const busy = busyId === a.id;
                const label = STATUS_LABEL[a.status];
                return (
                  <tr key={a.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-mono-num text-xs text-[#5B6862]">{a.applicationNo}</p>
                      <p className="font-medium text-[#18221E]">{bn ? a.memberNameBn : a.memberName}</p>
                      <p className="text-xs text-[#5B6862]">{a.memberCode} · {a.purpose}</p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-[#18221E]">{formatBDT(a.principalAmount, lang)}</p>
                      <p className="text-xs text-[#5B6862]">
                        {a.installmentCount} × {formatBDT(a.installmentAmount, lang)} · {a.interestMethod === 'FLAT' ? (bn ? 'ফ্ল্যাট' : 'flat') : bn ? 'ক্রমহ্রাসমান' : 'declining'} {a.interestRate}%
                      </p>
                      <p className={`text-xs ${a.effectiveRate > 24 ? 'font-semibold text-[#B93815]' : 'text-[#5B6862]'}`}>
                        {bn ? 'কার্যকর বার্ষিক হার' : 'Effective annual rate'} {a.effectiveRate}%
                      </p>
                      {a.requiresAdminApproval && (
                        <p className="mt-0.5 inline-block rounded bg-[#FFF4E0] px-1.5 py-0.5 text-[11px] font-semibold text-[#8A5A00]" title={bn ? 'সদস্যের মোট ঋণ ঝুঁকি' : "Member's total loan exposure"}>
                          {bn ? `অ্যাডমিন অনুমোদন প্রয়োজন · মোট ${formatBDT(a.exposure ?? 0, lang)}` : `Admin approval needed · exposure ${formatBDT(a.exposure ?? 0, lang)}`}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#5B6862]">
                      <p>
                        {a.appliedByName}
                        {mine && ` (${bn ? 'আপনি' : 'you'})`} · {formatDate(a.appliedAt.slice(0, 10), lang)}
                      </p>
                      {a.decidedByName && (
                        <p>
                          {bn ? 'সিদ্ধান্ত' : 'Decided by'}: {a.decidedByName}
                          {a.decisionNote ? ` — “${a.decisionNote}”` : ''}
                        </p>
                      )}
                      {a.approvalExpiresAt && (
                        <p className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {bn ? 'অনুমোদনের মেয়াদ' : 'Approval valid until'} {formatDate(a.approvalExpiresAt.slice(0, 10), lang)}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${label.cls}`}>{bn ? label.bn : label.en}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex justify-end gap-1.5">
                        {a.status === 'PENDING' && isApprover && !mine && (
                          <>
                            {(!a.requiresAdminApproval || user.role === 'ADMIN') && (
                              <button type="button" disabled={busy} onClick={() => approve(a)} className={`${btn} text-[#0F5E48]`}>
                                <CheckCircle2 className="inline h-3 w-3" /> {bn ? 'অনুমোদন' : 'Approve'}
                              </button>
                            )}
                            <button type="button" disabled={busy} onClick={() => reject(a)} className={`${btn} text-[#B93815]`}>
                              <XCircle className="inline h-3 w-3" /> {bn ? 'প্রত্যাখ্যান' : 'Reject'}
                            </button>
                          </>
                        )}
                        {a.status === 'PENDING' && isApprover && mine && (
                          <span className="self-center text-xs text-[#5B6862]">{bn ? 'অন্য একজনকে অনুমোদন করতে হবে' : 'Needs another approver'}</span>
                        )}
                        {a.status === 'APPROVED' && isApprover && (
                          <button type="button" disabled={busy} onClick={() => disburse(a)} className="rounded-md bg-[#0F5E48] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#0B4A38] disabled:opacity-50">
                            {bn ? 'বিতরণ' : 'Disburse'}
                          </button>
                        )}
                        {(a.status === 'PENDING' || a.status === 'APPROVED') && (mine || isApprover) && (
                          <button type="button" disabled={busy} onClick={() => cancel(a)} className={btn}>
                            {bn ? 'বাতিল' : 'Cancel'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
