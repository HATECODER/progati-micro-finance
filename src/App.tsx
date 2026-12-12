import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  BarChart3,
  Building2,
  ClipboardList,
  CreditCard,
  Globe,
  HelpCircle,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MessageSquareText,
  Menu,
  PiggyBank,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthUser,
  Branch,
  DashboardSummary,
  LedgerEntry,
  Loan,
  Member,
  Organization,
  PublicConfig,
  Samity,
  SavingsTransaction,
} from './shared/types.ts';
import { api, getStoredToken, setUnauthorizedHandler } from './client/api.ts';
import { LoginView } from './client/components/LoginView.tsx';
import { COPY, type Lang } from './client/i18n.ts';
import { DashboardView } from './client/components/DashboardView.tsx';
import { MembersView } from './client/components/MembersView.tsx';
import { LoansView } from './client/components/LoansView.tsx';
import { LedgerView, SavingsView } from './client/components/SavingsAndLedgerView.tsx';
import { OrgSettingsView } from './client/components/OrgSettingsView.tsx';
import { ReportsView } from './client/components/ReportsView.tsx';
import { SmsLogPanel } from './client/components/SmsLogPanel.tsx';
import { CollectionSheetView } from './client/components/CollectionSheetView.tsx';
import { ChangePasswordView } from './client/components/ChangePasswordView.tsx';
import { UsersView } from './client/components/UsersView.tsx';
import { PeriodClosePanel } from './client/components/PeriodClosePanel.tsx';
import { SetupView } from './client/components/SetupView.tsx';
import { FeedbackButton, FeedbackReviewView } from './client/components/FeedbackView.tsx';
import { flushQueue, isNetworkError, offlineQueue, sessionCache, sheetCache } from './client/offlineQueue.ts';

type TabKey = 'dashboard' | 'collection' | 'members' | 'loans' | 'savings' | 'ledger' | 'reports' | 'org' | 'users' | 'feedback';

export function App() {
  const [lang, setLang] = useState<Lang>('bn');
  const [activeTab, setActiveTab] = useState<TabKey>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);

  const [user, setUser] = useState<AuthUser | null>(null);
  const [org, setOrg] = useState<Organization | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [samities, setSamities] = useState<Samity[]>([]);
  const [publicConfig, setPublicConfig] = useState<PublicConfig | null>(null);

  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [savingsData, setSavingsData] = useState<{
    transactions: SavingsTransaction[];
    summary: { totalBalance: number; totalDeposits: number; totalWithdrawals: number };
  }>({
    transactions: [],
    summary: { totalBalance: 0, totalDeposits: 0, totalWithdrawals: 0 },
  });
  const [ledgerData, setLedgerData] = useState<{
    entries: LedgerEntry[];
    totals: { totalInflow: number; totalOutflow: number; netBalance: number };
  }>({
    entries: [],
    totals: { totalInflow: 0, totalOutflow: 0, netBalance: 0 },
  });

  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ msg: string; isError: boolean } | null>(null);

  const notify = useCallback((msg: string, isError = false) => {
    setToast({ msg, isError });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3600);
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    const meRes = await api.getMe();
    setUser(meRes.user);
    setOrg(meRes.org);
    setBranches(meRes.branches);
    setSamities(meRes.samities);
    // A temporary password must be replaced first; the server refuses every other request until then.
    // Not cached for offline use either, so the change cannot be skipped by going offline.
    if (meRes.user.mustChangePassword) return;
    const [dashRes, memRes, loanRes, savRes, ledRes] = await Promise.all([
      api.getDashboard(),
      api.getMembers(),
      api.getLoans(),
      api.getSavings(),
      api.getLedger(),
    ]);
    sessionCache.save(meRes);
    setDashboard(dashRes);
    setMembers(memRes.members);
    setLoans(loanRes.loans);
    setSavingsData(savRes);
    setLedgerData(ledRes);
  }, []);

  const resetSession = useCallback(() => {
    sessionCache.clear();
    sheetCache.clear();
    setUser(null);
    setOrg(null);
    setDashboard(null);
    setMembers([]);
    setLoans([]);
    setActiveTab('dashboard');
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(resetSession);
    return () => setUnauthorizedHandler(null);
  }, [resetSession]);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      try {
        const cfg = await api.getConfig().catch(() => null);
        if (!active) return;
        setPublicConfig(cfg);
        if (getStoredToken()) {
          await loadWorkspaceData().catch((err) => {
            // Opened without signal: keep working from the last session so collection sheets can be
            // viewed (from cache) and saved offline. Data views fill in once the device is back online.
            const cached = isNetworkError(err) ? sessionCache.load() : null;
            if (!cached) return resetSession();
            setUser(cached.user);
            setOrg(cached.org);
            setBranches(cached.branches);
            setSamities(cached.samities);
            setActiveTab('collection');
          });
        }
      } catch (err) {
        if (active) {
          notify(err instanceof Error ? err.message : 'Failed to initialize PROGOTI', true);
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    bootstrap();
    return () => {
      active = false;
    };
  }, [loadWorkspaceData, notify, resetSession]);

  // Send collection sheets saved offline as soon as the device is online (and on sign-in).
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const sync = () => {
      if (!navigator.onLine || offlineQueue.pendingCount(userId) === 0) return;
      void flushQueue(userId).then(async (r) => {
        if (r.sent.length) {
          notify(lang === 'bn' ? `${r.sent.length}টি অফলাইন শিট জমা হয়েছে।` : `${r.sent.length} offline sheet(s) sent.`);
          await loadWorkspaceData().catch(() => undefined);
        }
      });
    };
    sync();
    window.addEventListener('online', sync);
    const timer = window.setInterval(sync, 60_000);
    return () => {
      window.removeEventListener('online', sync);
      window.clearInterval(timer);
    };
  }, [userId, notify, loadWorkspaceData, lang]);

  async function handleLogout() {
    if (user && offlineQueue.pendingCount(user.id) > 0) {
      const ok = window.confirm(
        lang === 'bn'
          ? 'অফলাইনে সংরক্ষিত আদায় শিট এখনও জমা হয়নি। লগ আউট করলে আবার আপনার অ্যাকাউন্টে লগ ইন না করা পর্যন্ত সেগুলো পাঠানো যাবে না। লগ আউট করবেন?'
          : 'Collection sheets saved offline have not been sent yet. They can only be sent after you sign in again. Sign out anyway?',
      );
      if (!ok) return;
    }
    await api.logout().catch(() => undefined);
    resetSession();
  }

  const t = COPY[lang];

  const canAddSamity = user?.role === 'ADMIN' || user?.role === 'BRANCH_MANAGER';
  // Managers and admins bring over paper records, only for branches whose paper entry is still open.
  const canEnterOpening = user?.role === 'ADMIN' || user?.role === 'BRANCH_MANAGER';
  const paperEntryBranchIds = branches.filter((b) => b.paperEntryOpen === 1).map((b) => b.id);
  const goToSamities = () => {
    setActiveTab('org');
    setTimeout(() => document.getElementById('samities')?.scrollIntoView({ behavior: 'smooth' }), 50);
  };

  const navItems: Array<{ key: TabKey; label: string; icon: typeof LayoutDashboard }> = [
    { key: 'dashboard', label: t.navDashboard, icon: LayoutDashboard },
    { key: 'collection', label: lang === 'bn' ? 'আদায় শিট' : 'Collection Sheet', icon: ClipboardList },
    { key: 'members', label: t.navMembers, icon: Users },
    { key: 'loans', label: t.navLoans, icon: CreditCard },
    { key: 'savings', label: t.navSavings, icon: PiggyBank },
    { key: 'ledger', label: t.navLedger, icon: BookOpen },
    { key: 'reports', label: lang === 'bn' ? 'প্রতিবেদন' : 'Reports', icon: BarChart3 },
    { key: 'org', label: t.navOrg, icon: Building2 },
    ...(user && (user.role === 'ADMIN' || user.role === 'BRANCH_MANAGER')
      ? [{ key: 'users' as const, label: lang === 'bn' ? 'কর্মী' : 'Staff', icon: UserCog }]
      : []),
    ...(user?.role === 'ADMIN' ? [{ key: 'feedback' as const, label: lang === 'bn' ? 'মতামত' : 'Feedback', icon: MessageSquareText }] : []),
  ];
  const pageLabels = Object.fromEntries(navItems.map((n) => [n.key, n.label])) as Record<string, string>;

  if (!loading && !user && publicConfig?.needsSetup) {
    return (
      <SetupView
        lang={lang}
        onToggleLang={() => setLang((prev) => (prev === 'bn' ? 'en' : 'bn'))}
        onDone={async () => setPublicConfig(await api.getConfig())}
      />
    );
  }

  if (!loading && !user) {
    return (
      <LoginView
        config={publicConfig}
        lang={lang}
        onToggleLang={() => setLang((prev) => (prev === 'bn' ? 'en' : 'bn'))}
        onLoggedIn={loadWorkspaceData}
      />
    );
  }

  if (user?.mustChangePassword) {
    return (
      <ChangePasswordView
        lang={lang}
        user={user}
        forced
        onDone={loadWorkspaceData}
        onLogout={handleLogout}
        onNotify={notify}
      />
    );
  }

  if (loading && !dashboard) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F7F4]">
        <div className="text-center">
          <div className="mx-auto h-9 w-9 animate-spin rounded-full border-2 border-[#0F5E48] border-t-transparent" />
          <p className="mt-3 text-sm font-medium text-[#5B6862]">
            {lang === 'bn' ? 'প্রগতি হিসাব লোড হচ্ছে...' : 'Loading PROGOTI Core...'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-[#F6F7F4] text-[#18221E]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-[#DCE2DA] bg-white lg:flex">
        <div className="flex items-center gap-3 border-b border-[#E7ECE6] px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0F5E48] font-bold text-white">
            প্র
          </div>
          <div>
            <p className="font-heading text-base font-bold tracking-tight text-[#18221E]">{t.brand}</p>
            <p className="text-[11px] text-[#5B6862]">{t.brandSub}</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-[#EAF4F0] text-[#0F5E48]'
                    : 'text-[#5B6862] hover:bg-[#FAFBF9] hover:text-[#18221E]'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {user && org && (
          <div className="border-t border-[#E7ECE6] p-4 text-xs">
            <p className="font-semibold text-[#18221E]">{lang === 'bn' ? user.nameBn : user.name}</p>
            <p className="text-[#5B6862]">{user.role}</p>
            <p className="mt-1 truncate text-[11px] font-medium text-[#0F5E48]">
              {lang === 'bn' ? org.nameBn : org.name}
            </p>
          </div>
        )}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-black/40" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative z-10 flex w-64 flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-[#E7ECE6] px-4 py-4">
              <span className="font-heading text-base font-bold text-[#0F5E48]">{t.brand}</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)}>
                <X className="h-5 w-5 text-[#5B6862]" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 p-3">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${
                      activeTab === item.key ? 'bg-[#EAF4F0] text-[#0F5E48]' : 'text-[#5B6862]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header */}
        <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-[#DCE2DA] bg-white/95 px-4 py-3 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={lang === 'bn' ? 'মেনু' : 'Menu'}
              className="rounded-lg border border-[#DCE2DA] p-2 text-[#5B6862] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <h1 className="font-heading text-lg font-semibold text-[#18221E]">
                {navItems.find((i) => i.key === activeTab)?.label}
              </h1>
              {org && (
                <p className="text-xs text-[#5B6862]">
                  {lang === 'bn' ? org.nameBn : org.name} ({org.code})
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'bn' ? 'en' : 'bn'))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-3 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9]"
            >
              <Globe className="h-3.5 w-3.5 text-[#0F5E48]" />
              {lang === 'bn' ? 'EN' : 'বাংলা'}
            </button>
            <FeedbackButton lang={lang} page={activeTab} pageLabel={pageLabels[activeTab] ?? activeTab} onNotify={notify} />
            <a
              href="/manual-bn.html"
              target="_blank"
              rel="noopener"
              aria-label={lang === 'bn' ? 'কর্মীদের নির্দেশিকা' : 'Staff guide (Bangla)'}
              title={lang === 'bn' ? 'কর্মীদের নির্দেশিকা' : 'Staff guide (Bangla)'}
              className="inline-flex items-center gap-1 rounded-lg border border-[#DCE2DA] bg-white px-2 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9]"
            >
              <HelpCircle className="h-3.5 w-3.5 text-[#0F5E48]" />
              <span className="hidden sm:inline">{lang === 'bn' ? 'নির্দেশিকা' : 'Guide'}</span>
            </a>
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              aria-label={lang === 'bn' ? 'পাসওয়ার্ড পরিবর্তন' : 'Change password'}
              title={lang === 'bn' ? 'পাসওয়ার্ড পরিবর্তন' : 'Change password'}
              className="inline-flex items-center rounded-lg border border-[#DCE2DA] bg-white p-1.5 text-[#18221E] hover:bg-[#FAFBF9]"
            >
              <KeyRound className="h-3.5 w-3.5 text-[#0F5E48]" />
            </button>
            <button
              type="button"
              onClick={handleLogout}
              aria-label={lang === 'bn' ? 'লগ আউট' : 'Sign out'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-3 py-1.5 text-xs font-semibold text-[#18221E] hover:bg-[#FAFBF9]"
            >
              <LogOut className="h-3.5 w-3.5 text-[#B93815]" />
              {lang === 'bn' ? 'লগ আউট' : 'Sign out'}
            </button>
          </div>
        </header>

        {/* Page Body */}
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          {activeTab === 'dashboard' && dashboard && (
            <DashboardView
              data={dashboard}
              lang={lang}
              onQuickNavigate={(tab) => setActiveTab(tab)}
            />
          )}

          {activeTab === 'collection' && user && (
            <CollectionSheetView
              key={user.id}
              userId={user.id}
              samities={samities}
              role={user.role}
              lang={lang}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
              onGoToSamities={canAddSamity ? goToSamities : undefined}
            />
          )}

          {activeTab === 'members' && (
            <MembersView
              paperEntryBranchIds={canEnterOpening ? paperEntryBranchIds : []}
              members={members}
              samities={samities}
              lang={lang}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
              onGoToSamities={canAddSamity ? goToSamities : undefined}
            />
          )}

          {activeTab === 'loans' && user && (
            <LoansView
              user={user}
              paperEntryBranchIds={canEnterOpening ? paperEntryBranchIds : []}
              loans={loans}
              members={members}
              samities={samities}
              defaultInterestRate={org?.defaultInterestRate || 12}
              lang={lang}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {activeTab === 'savings' && (
            <SavingsView
              members={members}
              transactions={savingsData.transactions}
              summary={savingsData.summary}
              lang={lang}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {activeTab === 'ledger' && user && user.role !== 'FIELD_OFFICER' && (
            <div className="mb-5">
              <PeriodClosePanel role={user.role} lang={lang} onChanged={loadWorkspaceData} onNotify={notify} />
            </div>
          )}
          {activeTab === 'ledger' && (
            <LedgerView
              canReverse={user?.role === 'ADMIN' || user?.role === 'BRANCH_MANAGER'}
              entries={ledgerData.entries}
              totals={ledgerData.totals}
              branches={branches}
              lang={lang}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}

          {activeTab === 'reports' && user && <ReportsView lang={lang} role={user.role} onNotify={notify} />}

          {activeTab === 'org' && org && (
            <OrgSettingsView
              org={org}
              branches={branches}
              samities={samities}
              lang={lang}
              canEditSettings={user?.role === 'ADMIN'}
              onRefresh={loadWorkspaceData}
              onNotify={notify}
            />
          )}
          {activeTab === 'org' && user && (user.role === 'ADMIN' || user.role === 'BRANCH_MANAGER') && <SmsLogPanel lang={lang} />}
          {activeTab === 'users' && user && (user.role === 'ADMIN' || user.role === 'BRANCH_MANAGER') && (
            <UsersView lang={lang} currentUser={user} branches={branches} onNotify={notify} />
          )}

          {activeTab === 'feedback' && user?.role === 'ADMIN' && (
            <FeedbackReviewView lang={lang} branches={branches} pageLabels={pageLabels} onNotify={notify} />
          )}
        </main>
      </div>

      {showChangePassword && user && (
        <ChangePasswordView
          lang={lang}
          user={user}
          forced={false}
          onDone={(u) => {
            setUser(u);
            setShowChangePassword(false);
          }}
          onCancel={() => setShowChangePassword(false)}
          onLogout={handleLogout}
          onNotify={notify}
        />
      )}

      {/* Toast */}
      {toast && (
        <div
          className={`fixed right-4 bottom-4 z-50 rounded-lg px-4 py-3 text-sm font-medium text-white shadow-lg ${
            toast.isError ? 'bg-[#B93815]' : 'bg-[#0F5E48]'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default App;
