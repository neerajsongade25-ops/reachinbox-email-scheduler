import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlignLeft,
  ArrowLeft,
  Bold,
  Calendar,
  Clock,
  FileText,
  Italic,
  List,
  ListOrdered,
  Paperclip,
  Plus,
  Quote,
  Redo2,
  Strikethrough,
  Underline,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { emailsApi, sendersApi } from '../api/endpoints';
import { extractErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import { Button } from '../components/ui/Button';
import { SendersModal } from '../components/SendersModal';
import { formatBytes, toLocalDateTimeInputValue } from '../utils/format';
import type { ParsedRecipient, Sender } from '../types';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface LocalAttachment {
  file: File;
  previewUrl: string | null;
}

export function ComposePage() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  // Senders
  const [senders, setSenders] = useState<Sender[]>([]);
  const [selectedSenderId, setSelectedSenderId] = useState('');
  const [sendersModalOpen, setSendersModalOpen] = useState(false);

  // Recipients
  const [recipients, setRecipients] = useState<ParsedRecipient[]>([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [showAllChips, setShowAllChips] = useState(false);
  const [parsingCsv, setParsingCsv] = useState(false);

  // Subject & Scheduling Controls
  const [subject, setSubject] = useState('');
  const [delayBetweenSeconds, setDelayBetweenSeconds] = useState('2');
  const [hourlyLimit, setHourlyLimit] = useState('100');

  // Send Later Popover
  const [sendLaterOpen, setSendLaterOpen] = useState(false);
  const [scheduledDateTime, setScheduledDateTime] = useState('');
  const [draftDateTime, setDraftDateTime] = useState('');

  // Attachments & Rich Text Editor
  const [attachments, setAttachments] = useState<LocalAttachment[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const editorRef = useRef<HTMLDivElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const loadSenders = useCallback(async () => {
    try {
      const { data } = await sendersApi.list();
      setSenders(data.senders);
      if (data.senders.length > 0 && !selectedSenderId) {
        const def = data.senders.find((s) => s.isDefault) || data.senders[0];
        setSelectedSenderId(def.id);
        setHourlyLimit(String(def.hourlyLimit));
      }
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to load senders'), 'error');
    }
  }, [selectedSenderId, showToast]);

  useEffect(() => {
    loadSenders();
  }, [loadSenders]);

  // Cleanup object URLs for image previews
  useEffect(() => {
    return () => {
      attachments.forEach((a) => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      });
    };
  }, [attachments]);

  const handleSenderChange = (id: string) => {
    setSelectedSenderId(id);
    const chosen = senders.find((s) => s.id === id);
    if (chosen) {
      setHourlyLimit(String(chosen.hourlyLimit));
    }
  };

  const addRecipientEmail = (raw: string) => {
    const parts = raw
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    let added = 0;
    setRecipients((prev) => {
      const existing = new Set(prev.map((r) => r.email));
      const next = [...prev];
      for (const email of parts) {
        if (EMAIL_REGEX.test(email) && !existing.has(email)) {
          existing.add(email);
          next.push({ email });
          added++;
        }
      }
      return next;
    });

    if (parts.length > 0 && added === 0) {
      showToast('Enter a valid, non-duplicate email address', 'error');
    }
  };

  const handleRecipientKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === 'Tab') {
      if (recipientInput.trim()) {
        e.preventDefault();
        addRecipientEmail(recipientInput);
        setRecipientInput('');
      }
    } else if (e.key === 'Backspace' && !recipientInput && recipients.length > 0) {
      setRecipients((prev) => prev.slice(0, -1));
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setParsingCsv(true);
    try {
      const { data } = await emailsApi.parseCsv(file);
      if (data.count === 0) {
        showToast('No valid email addresses found in CSV file', 'error');
        return;
      }

      setRecipients((prev) => {
        const map = new Map(prev.map((r) => [r.email, r]));
        for (const r of data.recipients) {
          map.set(r.email, r);
        }
        return Array.from(map.values());
      });
      showToast(`Imported ${data.count} recipient(s) from ${file.name}`, 'success');
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to parse CSV file'), 'error');
    } finally {
      setParsingCsv(false);
    }
  };

  const handleAttachmentSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    const remainingSlots = 5 - attachments.length;
    if (remainingSlots <= 0) {
      showToast('Maximum 5 attachments allowed per email', 'error');
      return;
    }

    const validFiles: LocalAttachment[] = [];
    for (const file of files.slice(0, remainingSlots)) {
      if (file.size > 5 * 1024 * 1024) {
        showToast(`${file.name} exceeds 5MB limit`, 'error');
        continue;
      }
      validFiles.push({
        file,
        previewUrl: file.type.startsWith('image/')
          ? URL.createObjectURL(file)
          : null,
      });
    }

    setAttachments((prev) => [...prev, ...validFiles]);
  };

  const removeAttachment = (idx: number) => {
    setAttachments((prev) => {
      const target = prev[idx];
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const execFormat = (command: string, value?: string) => {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
  };

  const getPresetDate = (hoursFromTomorrowMidnight: number | 'in1min') => {
    const d = new Date();
    if (hoursFromTomorrowMidnight === 'in1min') {
      d.setMinutes(d.getMinutes() + 1);
      return toLocalDateTimeInputValue(d);
    }
    d.setDate(d.getDate() + 1);
    d.setHours(hoursFromTomorrowMidnight, 0, 0, 0);
    return toLocalDateTimeInputValue(d);
  };

  const handleSubmit = async () => {
    // Capture any un-committed email typed in the To input
    let finalRecipients = [...recipients];
    if (recipientInput.trim()) {
      const email = recipientInput.trim().toLowerCase();
      if (EMAIL_REGEX.test(email) && !finalRecipients.some((r) => r.email === email)) {
        finalRecipients.push({ email });
      }
    }

    const bodyHtml = editorRef.current?.innerHTML?.trim() || '';
    const bodyText = editorRef.current?.innerText?.trim() || '';

    if (!selectedSenderId) {
      showToast('Create or select an Ethereal sender first', 'error');
      setSendersModalOpen(true);
      return;
    }
    if (finalRecipients.length === 0) {
      showToast('Add at least one recipient email or upload a CSV list', 'error');
      return;
    }
    if (!subject.trim()) {
      showToast('Subject is required', 'error');
      return;
    }
    if (!bodyText) {
      showToast('Email body cannot be empty', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('senderId', selectedSenderId);
      formData.append('subject', subject.trim());
      formData.append('bodyHtml', bodyHtml);
      formData.append('bodyText', bodyText);
      formData.append('recipients', JSON.stringify(finalRecipients));
      formData.append('delayBetweenSeconds', String(Math.max(0, Number(delayBetweenSeconds) || 2)));
      formData.append('hourlyLimit', String(Math.max(1, Number(hourlyLimit) || 100)));

      if (scheduledDateTime) {
        formData.append('startTime', new Date(scheduledDateTime).toISOString());
      }

      for (const att of attachments) {
        formData.append('attachments', att.file);
      }

      const { data } = await emailsApi.schedule(formData);
      showToast(data.message, 'success');
      navigate('/dashboard');
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to schedule emails'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const displayedChips = showAllChips ? recipients : recipients.slice(0, 3);
  const hiddenCount = recipients.length - displayedChips.length;

  return (
    <div className="min-h-screen bg-white flex flex-col">
      {/* Top Action Bar */}
      <header className="sticky top-0 z-20 bg-white border-b border-gray-100 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="rounded-lg p-1.5 text-gray-600 hover:bg-gray-100 cursor-pointer"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h1 className="text-lg font-semibold text-gray-900">Compose New Email</h1>
        </div>

        <div className="relative flex items-center gap-3">
          {/* Attachment Trigger */}
          <input
            ref={attachInputRef}
            type="file"
            multiple
            onChange={handleAttachmentSelect}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => attachInputRef.current?.click()}
            title="Attach files"
            className={`relative rounded-lg p-2 transition-colors cursor-pointer ${
              attachments.length > 0
                ? 'text-[#00A83E] bg-[#E7F6EC]/60'
                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
            }`}
          >
            <Paperclip className="h-4 w-4" />
            {attachments.length > 0 && (
              <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-bold text-[#00A83E] shadow-xs border border-green-100">
                {attachments.length}
              </span>
            )}
          </button>

          {/* Send Later Clock Trigger */}
          <button
            type="button"
            onClick={() => {
              setDraftDateTime(scheduledDateTime);
              setSendLaterOpen((v) => !v);
            }}
            title="Schedule start time"
            className={`rounded-lg p-2 transition-colors cursor-pointer ${
              scheduledDateTime
                ? 'text-[#00A83E] bg-[#E7F6EC]/60'
                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600'
            }`}
          >
            <Clock className="h-4 w-4" />
          </button>

          {/* Send / Send Later CTA */}
          <Button
            variant="outline"
            pill
            loading={submitting}
            onClick={handleSubmit}
            className="px-5 font-semibold"
          >
            {scheduledDateTime ? 'Send Later' : 'Send'}
          </Button>

          {/* Send Later Popover (Figma) */}
          {sendLaterOpen && (
            <div className="absolute right-0 top-12 z-30 w-72 rounded-2xl border border-gray-100 bg-white p-5 shadow-xl">
              <div className="text-sm font-semibold text-gray-900 mb-3">Send Later</div>

              <label className="block relative mb-3">
                <span className="sr-only">Pick date & time</span>
                <div className="flex items-center border-b border-gray-200 pb-2">
                  <input
                    type="datetime-local"
                    value={draftDateTime}
                    onChange={(e) => setDraftDateTime(e.target.value)}
                    className="w-full text-xs text-gray-700 focus:outline-none"
                  />
                  <Calendar className="h-4 w-4 text-gray-400 shrink-0 ml-1 pointer-events-none" />
                </div>
              </label>

              <div className="space-y-1.5 text-xs text-gray-600 mb-5">
                <button
                  type="button"
                  onClick={() => setDraftDateTime(getPresetDate('in1min'))}
                  className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-gray-50 cursor-pointer text-[#00A83E] font-medium"
                >
                  In 1 minute (Quick Demo)
                </button>
                <button
                  type="button"
                  onClick={() => setDraftDateTime(getPresetDate(10))}
                  className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-gray-50 cursor-pointer"
                >
                  Tomorrow, 10:00 AM
                </button>
                <button
                  type="button"
                  onClick={() => setDraftDateTime(getPresetDate(11))}
                  className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-gray-50 cursor-pointer"
                >
                  Tomorrow, 11:00 AM
                </button>
                <button
                  type="button"
                  onClick={() => setDraftDateTime(getPresetDate(15))}
                  className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-gray-50 cursor-pointer"
                >
                  Tomorrow, 3:00 PM
                </button>
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setScheduledDateTime('');
                    setDraftDateTime('');
                    setSendLaterOpen(false);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-900 cursor-pointer"
                >
                  Cancel
                </button>
                <Button
                  variant="outline"
                  pill
                  size="sm"
                  onClick={() => {
                    setScheduledDateTime(draftDateTime);
                    setSendLaterOpen(false);
                  }}
                >
                  Done
                </Button>
              </div>
            </div>
          )}
        </div>
      </header>

      {/* Main Form Container */}
      <div className="mx-auto w-full max-w-4xl px-6 py-7 flex-1">
        {/* Scheduled Banner */}
        {scheduledDateTime && (
          <div className="mb-4 flex items-center justify-between rounded-xl bg-[#E7F6EC] px-4 py-2 text-xs text-[#007E2E]">
            <span className="flex items-center gap-2 font-medium">
              <Clock className="h-3.5 w-3.5" />
              Scheduled to start on {new Date(scheduledDateTime).toLocaleString()}
            </span>
            <button
              type="button"
              onClick={() => setScheduledDateTime('')}
              className="hover:underline cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}

        {/* From Row */}
        <div className="flex items-center gap-4 py-3">
          <label className="w-16 text-xs font-medium text-gray-500">From</label>
          <div className="flex items-center gap-2 flex-wrap">
            {senders.length > 0 ? (
              <select
                value={selectedSenderId}
                onChange={(e) => handleSenderChange(e.target.value)}
                className="rounded-lg bg-[#F4F6F5] px-3.5 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-[#00A83E]/30 cursor-pointer"
              >
                {senders.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.email} ({s.name})
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-amber-600 bg-amber-50 px-3 py-1.5 rounded-lg">
                No Ethereal sender configured yet
              </span>
            )}
            <button
              type="button"
              onClick={() => setSendersModalOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#00A83E] hover:underline cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Manage Senders
            </button>
          </div>
        </div>

        {/* To Row (Chips + Upload List CSV) */}
        <div className="flex items-start gap-4 py-3 border-b border-gray-100">
          <label className="w-16 pt-1.5 text-xs font-medium text-gray-500">To</label>
          <div className="flex-1 flex flex-wrap items-center gap-1.5 min-w-0">
            {displayedChips.map((r) => (
              <span
                key={r.email}
                className="inline-flex items-center gap-1 rounded-full border border-[#00A83E] bg-[#F4FBF6] px-2.5 py-0.5 text-xs text-gray-800"
              >
                {r.email}
                <button
                  type="button"
                  onClick={() =>
                    setRecipients((prev) => prev.filter((item) => item.email !== r.email))
                  }
                  className="text-gray-400 hover:text-gray-700 cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}

            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllChips(true)}
                className="rounded-full border border-[#00A83E] bg-[#F4FBF6] px-2.5 py-0.5 text-xs font-medium text-[#00A83E] cursor-pointer"
              >
                +{hiddenCount}
              </button>
            )}

            {showAllChips && recipients.length > 3 && (
              <button
                type="button"
                onClick={() => setShowAllChips(false)}
                className="text-xs text-gray-400 hover:text-gray-600 px-1 cursor-pointer"
              >
                Show less
              </button>
            )}

            <input
              type="text"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              onKeyDown={handleRecipientKeyDown}
              onBlur={() => {
                if (recipientInput.trim()) {
                  addRecipientEmail(recipientInput);
                  setRecipientInput('');
                }
              }}
              placeholder={
                recipients.length === 0
                  ? 'recipient@example.com (press Enter to add)'
                  : 'Add more...'
              }
              className="flex-1 min-w-[160px] py-1 text-sm text-gray-900 placeholder-gray-400 focus:outline-none"
            />
          </div>

          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,.txt"
            onChange={handleCsvUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={parsingCsv}
            onClick={() => csvInputRef.current?.click()}
            className="shrink-0 inline-flex items-center gap-1.5 pt-1 text-xs font-medium text-[#00A83E] hover:underline cursor-pointer disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            {parsingCsv ? 'Parsing...' : 'Upload List'}
          </button>
        </div>

        {/* Subject Row */}
        <div className="flex items-center gap-4 py-3 border-b border-gray-100">
          <label className="w-16 text-xs font-medium text-gray-500">Subject</label>
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            className="flex-1 text-sm text-gray-900 placeholder-gray-400 focus:outline-none"
          />
        </div>

        {/* Delay & Hourly Limit Row */}
        <div className="flex flex-wrap items-center gap-6 py-4">
          <div className="flex items-center gap-3">
            <label className="text-xs font-medium text-gray-700">
              Delay between 2 emails
            </label>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                max={3600}
                value={delayBetweenSeconds}
                onChange={(e) => setDelayBetweenSeconds(e.target.value)}
                className="w-16 rounded-lg border border-gray-200 px-2.5 py-1.5 text-center text-sm text-gray-800 focus:border-[#00A83E] focus:outline-none"
              />
              <span className="text-xs text-gray-400">sec</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <label className="text-xs font-medium text-gray-700">Hourly Limit</label>
            <input
              type="number"
              min={1}
              max={10000}
              value={hourlyLimit}
              onChange={(e) => setHourlyLimit(e.target.value)}
              className="w-16 rounded-lg border border-gray-200 px-2.5 py-1.5 text-center text-sm text-gray-800 focus:border-[#00A83E] focus:outline-none"
            />
          </div>

          {recipients.length > 0 && (
            <span className="ml-auto text-xs text-gray-400">
              {recipients.length} recipient{recipients.length === 1 ? '' : 's'} queued
            </span>
          )}
        </div>

        {/* Rich Text Editor Area */}
        <div className="rounded-2xl bg-[#F8F9FA] p-4 border border-gray-100">
          {/* Toolbar */}
          <div className="mb-3 inline-flex flex-wrap items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 border border-gray-100 shadow-2xs text-gray-600">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('undo')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Undo"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('redo')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Redo"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>

            <div className="mx-1 h-4 w-px bg-gray-200" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('bold')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Bold"
            >
              <Bold className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('italic')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Italic"
            >
              <Italic className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('underline')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Underline"
            >
              <Underline className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('strikeThrough')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Strikethrough"
            >
              <Strikethrough className="h-3.5 w-3.5" />
            </button>

            <div className="mx-1 h-4 w-px bg-gray-200" />

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('justifyLeft')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Align Left"
            >
              <AlignLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('insertOrderedList')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Numbered List"
            >
              <ListOrdered className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('insertUnorderedList')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Bullet List"
            >
              <List className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => execFormat('formatBlock', 'blockquote')}
              className="p-1.5 rounded hover:bg-gray-100 cursor-pointer"
              title="Blockquote"
            >
              <Quote className="h-3.5 w-3.5" />
            </button>
          </div>

          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            data-placeholder="Type Your Reply..."
            className="min-h-[260px] text-sm text-gray-800 leading-relaxed focus:outline-none empty:before:content-[attr(data-placeholder)] empty:before:text-gray-400"
          />
        </div>

        {/* Attachment Preview Cards (Figma) */}
        {attachments.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-3">
            {attachments.map((att, idx) => (
              <div
                key={`${att.file.name}-${idx}`}
                className="relative w-44 rounded-xl border border-gray-200 bg-white overflow-hidden shadow-2xs"
              >
                <button
                  type="button"
                  onClick={() => removeAttachment(idx)}
                  className="absolute right-1.5 top-1.5 z-10 rounded-full bg-black/60 p-1 text-white hover:bg-black cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
                {att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.file.name}
                    className="h-24 w-full object-cover"
                  />
                ) : (
                  <div className="h-24 w-full bg-gray-50 flex items-center justify-center text-gray-400">
                    <FileText className="h-8 w-8" />
                  </div>
                )}
                <div className="p-2">
                  <div className="truncate text-xs font-medium text-gray-800">
                    {att.file.name}
                  </div>
                  <div className="text-[11px] text-gray-400">
                    {formatBytes(att.file.size)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <SendersModal
        isOpen={sendersModalOpen}
        onClose={() => setSendersModalOpen(false)}
        senders={senders}
        onUpdated={loadSenders}
      />
    </div>
  );
}