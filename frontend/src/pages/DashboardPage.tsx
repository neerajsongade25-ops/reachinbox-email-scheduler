import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Clock,
  ExternalLink,
  Filter,
  Inbox,
  LogOut,
  Mail,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  Star,
  Unplug,
  X,
} from 'lucide-react';
import { emailsApi, sendersApi, slackApi } from '../api/endpoints';
import { API_BASE_URL, extractErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Button } from '../components/ui/Button';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { SendersModal } from '../components/SendersModal';
import { formatScheduledBadge } from '../utils/format';
import type { EmailItem, EmailStats, EmailTab, Sender } from '../types';

export function DashboardPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, slack, refreshUser, logout } = useAuth();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<EmailTab>('scheduled');
  const [emails, setEmails] = useState<EmailItem[]>([]);
  const [stats, setStats] = useState<EmailStats | null>(null);
  const [senders, setSenders] = useState<Sender[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Search & filters (Elasticsearch)
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchEngine, setSearchEngine] = useState<string | null>(null);
  const [starredOnly, setStarredOnly] = useState(false);

  // Menus & Modals
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [sendersModalOpen, setSendersModalOpen] = useState(false);
  const [slackBusy, setSlackBusy] = useState(false);

  // Handle Slack OAuth redirect query params
  useEffect(() => {
    const slackParam = searchParams.get('slack');
    if (!slackParam) return;

    if (slackParam === 'connected') {
      showToast('Slack connected! Rate-limit alerts are now active.', 'success');
      refreshUser();
    } else {
      showToast('Slack connection failed. Please try again.', 'error');
    }
    searchParams.delete('slack');
    setSearchParams(searchParams, { replace: true });
  }, [searchParams, setSearchParams, showToast, refreshUser]);

  // Debounce search input for Elasticsearch
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const loadSenders = useCallback(async () => {
    try {
      const { data } = await sendersApi.list();
      setSenders(data.senders);
    } catch {
      // handled silently on dashboard load
    }
  }, []);

  const loadData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      else setRefreshing(true);

      try {
        const [statsRes, listRes] = await Promise.all([
          emailsApi.stats(),
          debouncedQuery
            ? emailsApi.search({ q: debouncedQuery, status: activeTab, limit: 50 })
            : emailsApi.list({ status: activeTab, limit: 50 }),
        ]);

        setStats(statsRes.data);
        setEmails(listRes.data.emails);
        setSearchEngine(
          'engine' in listRes.data && typeof listRes.data.engine === 'string'
            ? listRes.data.engine
            : null
        );
      } catch (err) {
        if (!silent) {
          showToast(extractErrorMessage(err, 'Failed to load emails'), 'error');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeTab, debouncedQuery, showToast]
  );

  useEffect(() => {
    loadSenders();
  }, [loadSenders]);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Auto-poll every 10s so scheduled emails update live as BullMQ sends them
  useEffect(() => {
    const interval = setInterval(() => {
      loadData(true);
    }, 10000);
    return () => clearInterval(interval);
  }, [loadData]);

  const handleToggleStar = async (e: React.MouseEvent, emailId: string) => {
    e.stopPropagation();
    setEmails((prev) =>
      prev.map((item) =>
        item.id === emailId ? { ...item, isStarred: !item.isStarred } : item
      )
    );
    try {
      await emailsApi.toggleStar(emailId);
    } catch {
      // revert on error
      loadData(true);
    }
  };

  const handleConnectSlack = async () => {
    setSlackBusy(true);
    try {
      const { data } = await slackApi.getAuthUrl();
      window.location.href = data.url;
    } catch (err) {
      showToast(extractErrorMessage(err, 'Slack OAuth is not configured on backend'), 'error');
      setSlackBusy(false);
    }
  };

  const handleTestSlack = async () => {
    setSlackBusy(true);
    try {
      const { data } = await slackApi.sendTest();
      showToast(data.message, 'success');
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to send Slack test message'), 'error');
    } finally {
      setSlackBusy(false);
    }
  };

  const handleDisconnectSlack = async () => {
    setSlackBusy(true);
    try {
      await slackApi.disconnect();
      await refreshUser();
      showToast('Slack disconnected', 'info');
    } catch (err) {
      showToast(extractErrorMessage(err), 'error');
    } finally {
      setSlackBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const visibleEmails = starredOnly
    ? emails.filter((item) => item.isStarred)
    : emails;

  const userInitial = (user?.name || user?.email || 'U').charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-white flex">
      {/* Left Sidebar */}
      <aside className="w-[248px] shrink-0 border-r border-gray-100 px-4 py-5 flex flex-col justify-between bg-white">
        <div>
          {/* Brand Header */}
          <div className="px-2 mb-5 flex items-center justify-between">
            <span className="text-2xl font-black tracking-tight text-gray-950 select-none">
              ONG
            </span>
            <span className="rounded-md bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
              ReachInbox
            </span>
          </div>

          {/* User Profile Card */}
          <div className="relative mb-4">
            <button
              type="button"
              onClick={() => setProfileMenuOpen((v) => !v)}
              className="w-full flex items-center gap-2.5 rounded-xl bg-[#F5F7F6] hover:bg-[#EDF1EF] p-2.5 text-left transition-colors cursor-pointer"
            >
              {user?.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.name}
                  className="h-9 w-9 rounded-full object-cover shrink-0"
                />
              ) : (
                <div className="h-9 w-9 rounded-full bg-[#00A83E] text-white font-semibold text-sm flex items-center justify-center shrink-0">
                  {userInitial}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold text-gray-900">
                  {user?.name || 'User'}
                </div>
                <div className="truncate text-[11px] text-gray-500">
                  {user?.email}
                </div>
              </div>
              <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" />
            </button>

            {profileMenuOpen && (
              <div className="absolute left-0 right-0 mt-1.5 z-30 rounded-xl border border-gray-100 bg-white py-1.5 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSendersModalOpen(true);
                  }}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-xs text-gray-700 hover:bg-gray-50 cursor-pointer"
                >
                  <Mail className="h-3.5 w-3.5 text-gray-400" />
                  Manage Senders ({senders.length})
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full flex items-center gap-2 px-3.5 py-2 text-xs text-red-600 hover:bg-red-50 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Logout
                </button>
              </div>
            )}
          </div>

          {/* Compose Pill Button */}
          <Button
            variant="outline"
            pill
            className="w-full py-2.5 mb-6 font-semibold"
            onClick={() => navigate('/compose')}
          >
            Compose
          </Button>

          {/* CORE Nav */}
          <div className="px-2 mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-400">
            CORE
          </div>
          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab('scheduled')}
              className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors cursor-pointer ${
                activeTab === 'scheduled'
                  ? 'bg-[#E7F6EC] font-semibold text-gray-900'
                  : 'text-gray-600 hover:bg-gray-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Clock className="h-4 w-4 text-gray-600" />
                Scheduled
              </span>
              <span className="text-xs text-gray-500">
                {stats?.emails.scheduled ?? 0}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('sent')}
              className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors cursor-pointer ${
                activeTab === 'sent'
                  ? 'bg-[#E7F6EC] font-semibold text-gray-900'
                  : 'text-gray-600 hover:bg-gray-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Send className="h-4 w-4 text-gray-600" />
                Sent
              </span>
              <span className="text-xs text-gray-500">
                {stats?.emails.sent ?? 0}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('failed')}
              className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors cursor-pointer ${
                activeTab === 'failed'
                  ? 'bg-[#E7F6EC] font-semibold text-gray-900'
                  : 'text-gray-600 hover:bg-gray-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="h-4 w-4 text-gray-600" />
                Failed
              </span>
              <span className="text-xs text-gray-500">
                {stats?.emails.failed ?? 0}
              </span>
            </button>
          </nav>

          {/* Tools & Integrations */}
          <div className="px-2 mt-7 mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-400">
            TOOLS
          </div>
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => setSendersModalOpen(true)}
              className="w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-gray-600 hover:bg-gray-50 cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Mail className="h-4 w-4 text-gray-500" />
                Senders
              </span>
              <span className="text-xs text-gray-400">{senders.length}</span>
            </button>

            <a
              href={`${API_BASE_URL}/admin/queues`}
              target="_blank"
              rel="noreferrer"
              className="w-full flex items-center justify-between rounded-lg px-3 py-2 text-sm text-gray-600 hover:bg-gray-50"
            >
              <span className="flex items-center gap-2.5">
                <Activity className="h-4 w-4 text-gray-500" />
                BullMQ Queue
              </span>
              <ExternalLink className="h-3.5 w-3.5 text-gray-400" />
            </a>
          </div>
        </div>

        {/* Slack Rate-Limit Notification Card */}
        <div className="mt-6 rounded-xl border border-gray-100 bg-[#F9FAFB] p-3">
          <div className="flex items-center justify-between mb-1.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-800">
              <MessageSquare className="h-3.5 w-3.5 text-[#00A83E]" />
              Slack Alerts
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                slack.connected ? 'bg-[#00A83E]' : 'bg-gray-300'
              }`}
            />
          </div>

          {slack.connected ? (
            <div className="space-y-2">
              <p className="text-[11px] text-gray-500 leading-snug">
                Connected to <strong className="text-gray-700">{slack.channelName}</strong>
                {slack.teamName ? ` (${slack.teamName})` : ''}
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1 text-[11px] py-1"
                  disabled={slackBusy}
                  onClick={handleTestSlack}
                >
                  Test Alert
                </Button>
                <button
                  type="button"
                  disabled={slackBusy}
                  onClick={handleDisconnectSlack}
                  title="Disconnect Slack"
                  className="rounded-lg border border-gray-200 p-1.5 text-gray-500 hover:border-red-200 hover:bg-red-50 hover:text-red-500 cursor-pointer"
                >
                  <Unplug className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-[11px] text-gray-500 leading-snug">
                Get instant Slack alerts when a sender hits its hourly limit.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="w-full text-xs py-1.5"
                loading={slackBusy}
                onClick={handleConnectSlack}
              >
                Connect Slack
              </Button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Email Feed */}
      <main className="flex-1 flex flex-col min-w-0 bg-white">
        {/* Top Search Toolbar */}
        <header className="px-6 py-4 flex items-center gap-3 border-b border-gray-100">
          <div className="relative flex-1 max-w-xl">
            <Search className="h-4 w-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search emails by recipient, subject, or content..."
              className="w-full rounded-full bg-[#F4F6F5] pl-10 pr-9 py-2 text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-[#00A83E]/30"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setStarredOnly((v) => !v)}
            title={starredOnly ? 'Showing starred only' : 'Filter starred emails'}
            className={`rounded-lg p-2 transition-colors cursor-pointer ${
              starredOnly
                ? 'bg-[#E7F6EC] text-[#00A83E]'
                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
            }`}
          >
            <Filter className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => loadData(true)}
            title="Refresh"
            className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 hover:text-gray-600 cursor-pointer"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin text-[#00A83E]' : ''}`} />
          </button>

          {searchEngine && debouncedQuery && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-600">
              Elasticsearch
            </span>
          )}

          {stats?.queue && (
            <div className="hidden lg:flex items-center gap-2 ml-auto text-[11px] text-gray-400">
              <span>Delayed: {stats.queue.delayed ?? 0}</span>
              <span>·</span>
              <span>Active: {stats.queue.active ?? 0}</span>
              <span>·</span>
              <span>Completed: {stats.queue.completed ?? 0}</span>
            </div>
          )}
        </header>

        {/* Email Rows */}
        <div className="flex-1 overflow-y-auto px-6">
          {loading ? (
            <Spinner label="Loading emails..." />
          ) : visibleEmails.length === 0 ? (
            <EmptyState
              icon={<Inbox className="h-5 w-5" />}
              title={
                debouncedQuery
                  ? `No results for "${debouncedQuery}"`
                  : `No ${activeTab} emails yet`
              }
              description={
                debouncedQuery
                  ? 'Try searching by recipient address, subject keywords, or switch tabs.'
                  : activeTab === 'scheduled'
                    ? 'Click Compose to schedule an email or upload a CSV lead list.'
                    : activeTab === 'sent'
                      ? 'Delivered Ethereal emails will appear here automatically once sent.'
                      : 'Great news — none of your email jobs have failed.'
              }
              action={
                activeTab === 'scheduled' && !debouncedQuery ? (
                  <Button variant="outline" pill onClick={() => navigate('/compose')}>
                    Compose New Email
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="divide-y divide-gray-100">
              {visibleEmails.map((item) => (
                <div
                  key={item.id}
                  onClick={() => navigate(`/emails/${item.id}`)}
                  className="group flex items-center gap-4 py-3.5 px-2 -mx-2 rounded-lg hover:bg-gray-50/80 transition-colors cursor-pointer"
                >
                  {/* Recipient */}
                  <div className="w-48 shrink-0 truncate text-sm font-medium text-gray-900">
                    To: {item.recipientName || item.recipientEmail}
                  </div>

                  {/* Status Pill + Subject + Preview Snippet */}
                  <div className="flex-1 min-w-0 flex items-center gap-2.5">
                    {item.status === 'sent' ? (
                      <span className="shrink-0 rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-600">
                        Sent
                      </span>
                    ) : item.status === 'failed' ? (
                      <span className="shrink-0 rounded-full bg-red-50 border border-red-100 px-2.5 py-0.5 text-xs font-medium text-red-600">
                        Failed
                      </span>
                    ) : (
                      <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-[#FFF4E5] border border-[#FDE2BF] px-2.5 py-0.5 text-xs font-medium text-[#D97706]">
                        <Clock className="h-3 w-3" />
                        {formatScheduledBadge(item.scheduledAt)}
                        {item.status === 'rate_limited' && ' · Rate Limited'}
                      </span>
                    )}

                    <div className="truncate text-sm">
                      <span className="font-medium text-gray-900">{item.subject}</span>
                      {item.bodyText && (
                        <span className="text-gray-400"> — {item.bodyText}</span>
                      )}
                    </div>
                  </div>

                  {/* Star Toggle */}
                  <button
                    type="button"
                    onClick={(e) => handleToggleStar(e, item.id)}
                    className="shrink-0 p-1 text-gray-300 hover:text-amber-400 cursor-pointer"
                    aria-label="Star email"
                  >
                    <Star
                      className={`h-4 w-4 ${
                        item.isStarred ? 'fill-amber-400 text-amber-400' : ''
                      }`}
                    />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </main>

      <SendersModal
        isOpen={sendersModalOpen}
        onClose={() => setSendersModalOpen(false)}
        senders={senders}
        onUpdated={loadSenders}
      />
    </div>
  );
}