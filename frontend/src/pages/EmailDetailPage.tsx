import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Star,
  Trash2,
} from 'lucide-react';
import { emailsApi } from '../api/endpoints';
import { extractErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { Spinner } from '../components/ui/Spinner';
import { formatBytes, formatDetailDate } from '../utils/format';
import type { EmailAttachment, EmailItem } from '../types';

export function EmailDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [email, setEmail] = useState<EmailItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!id) return;
    let active = true;
    const createdUrls: string[] = [];

    async function load() {
      setLoading(true);
      try {
        const { data } = await emailsApi.getById(id!);
        if (!active) return;
        setEmail(data.email);

        // Fetch authenticated preview thumbnails for image attachments
        const imageAtts = (data.email.attachments || []).filter((a) =>
          a.mimeType.startsWith('image/')
        );
        const entries = await Promise.all(
          imageAtts.map(async (att) => {
            try {
              const res = await emailsApi.fetchAttachmentBlob(data.email.id, att.id);
              const url = URL.createObjectURL(res.data);
              createdUrls.push(url);
              return [att.id, url] as const;
            } catch {
              return null;
            }
          })
        );

        if (active) {
          const map: Record<string, string> = {};
          for (const entry of entries) {
            if (entry) map[entry[0]] = entry[1];
          }
          setThumbUrls(map);
        }
      } catch (err) {
        if (active) {
          showToast(extractErrorMessage(err, 'Email not found'), 'error');
          navigate('/dashboard');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
      createdUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [id, navigate, showToast]);

  const handleToggleStar = async () => {
    if (!email) return;
    const next = !email.isStarred;
    setEmail({ ...email, isStarred: next });
    try {
      await emailsApi.toggleStar(email.id);
    } catch {
      setEmail({ ...email, isStarred: !next });
    }
  };

  const handleDelete = async () => {
    if (!email) return;
    try {
      await emailsApi.remove(email.id);
      showToast('Email deleted', 'info');
      navigate('/dashboard');
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to delete email'), 'error');
    }
  };

  const handleDownloadAttachment = async (att: EmailAttachment) => {
    if (!email) return;
    try {
      const { data } = await emailsApi.fetchAttachmentBlob(email.id, att.id);
      const url = URL.createObjectURL(data);
      const link = document.createElement('a');
      link.href = url;
      link.download = att.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      showToast('Failed to download attachment', 'error');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-white flex items-center justify-center">
        <Spinner label="Loading email..." />
      </div>
    );
  }

  if (!email) return null;

  const senderInitial = (email.senderName || email.senderEmail || 'S')
    .charAt(0)
    .toUpperCase();
  const userInitial = (user?.name || user?.email || 'U').charAt(0).toUpperCase();

  return (
    <div className="min-h-screen bg-white flex flex-col">
      {/* Top Subject Header */}
      <header className="sticky top-0 z-10 bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="rounded-lg p-1.5 text-gray-600 hover:bg-gray-100 cursor-pointer shrink-0"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h1 className="truncate text-lg font-semibold text-gray-900">
            {email.subject}
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {email.etherealPreviewUrl && (
            <a
              href={email.etherealPreviewUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#00A83E] bg-[#E7F6EC]/50 px-3 py-1 text-xs font-medium text-[#00A83E] hover:bg-[#E7F6EC]"
            >
              Ethereal Preview
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          <button
            type="button"
            onClick={handleToggleStar}
            className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 cursor-pointer"
            title="Star email"
          >
            <Star
              className={`h-4 w-4 ${
                email.isStarred ? 'fill-amber-400 text-amber-400' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={handleDelete}
            className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-500 cursor-pointer"
            title="Delete email"
          >
            <Trash2 className="h-4 w-4" />
          </button>

          <div className="h-5 w-px bg-gray-200 mx-1" />

          {user?.avatarUrl ? (
            <img
              src={user.avatarUrl}
              alt={user.name}
              className="h-8 w-8 rounded-full object-cover"
            />
          ) : (
            <div className="h-8 w-8 rounded-full bg-gray-800 text-white text-xs font-semibold flex items-center justify-center">
              {userInitial}
            </div>
          )}
        </div>
      </header>

      {/* Email Content */}
      <main className="mx-auto w-full max-w-3xl px-6 py-8">
        {/* Status Banner for Scheduled / Rate-Limited / Failed */}
        {email.status !== 'sent' && (
          <div
            className={`mb-6 flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs ${
              email.status === 'failed'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-amber-200 bg-[#FFF4E5] text-amber-800'
            }`}
          >
            {email.status === 'failed' ? (
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <Clock className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <div>
              <div className="font-semibold capitalize">
                Status: {email.status.replace('_', ' ')}
              </div>
              <div className="mt-0.5">
                Scheduled for {new Date(email.scheduledAt).toLocaleString()}
                {email.errorMessage ? ` · ${email.errorMessage}` : ''}
              </div>
            </div>
          </div>
        )}

        {/* Sender & Recipient Metadata */}
        <div className="flex items-start justify-between gap-4 mb-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00A83E] text-white font-semibold text-sm">
              {senderInitial}
            </div>
            <div>
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className="text-sm font-semibold text-gray-900">
                  {email.senderName}
                </span>
                <span className="text-xs text-gray-400">&lt;{email.senderEmail}&gt;</span>
              </div>
              <div className="text-xs text-gray-500 mt-0.5">
                to {email.recipientName ? `${email.recipientName} <${email.recipientEmail}>` : email.recipientEmail}
              </div>
            </div>
          </div>

          <div className="text-xs text-gray-400 shrink-0">
            {formatDetailDate(email.sentAt || email.scheduledAt)}
          </div>
        </div>

        {/* Rendered HTML Body */}
        <div
          className="pl-13 text-sm text-gray-800 leading-relaxed space-y-3 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-400 [&_blockquote]:bg-amber-50/70 [&_blockquote]:px-4 [&_blockquote]:py-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
          dangerouslySetInnerHTML={{
            __html: email.bodyHtml || `<p>${email.bodyText || ''}</p>`,
          }}
        />

        {/* Attachments Grid (Figma) */}
        {email.attachments && email.attachments.length > 0 && (
          <div className="pl-13 mt-8 flex flex-wrap gap-3">
            {email.attachments.map((att) => (
              <button
                key={att.id}
                type="button"
                onClick={() => handleDownloadAttachment(att)}
                className="group w-48 text-left rounded-xl border border-gray-200 bg-white overflow-hidden hover:border-[#00A83E] transition-colors cursor-pointer"
              >
                {thumbUrls[att.id] ? (
                  <img
                    src={thumbUrls[att.id]}
                    alt={att.filename}
                    className="h-28 w-full object-cover"
                  />
                ) : (
                  <div className="h-28 w-full bg-gray-50 flex items-center justify-center text-gray-400">
                    <FileText className="h-8 w-8" />
                  </div>
                )}
                <div className="p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-gray-800">
                      {att.filename}
                    </div>
                    <div className="text-[11px] text-gray-400">
                      {formatBytes(att.sizeBytes)}
                    </div>
                  </div>
                  <Download className="h-3.5 w-3.5 text-gray-400 group-hover:text-[#00A83E] shrink-0" />
                </div>
              </button>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}