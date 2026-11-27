import { useState } from 'react';
import { Mail, Plus, Trash2, CheckCircle2 } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { sendersApi } from '../api/endpoints';
import { extractErrorMessage } from '../api/client';
import { useToast } from '../context/ToastContext';
import type { Sender } from '../types';

interface SendersModalProps {
  isOpen: boolean;
  onClose: () => void;
  senders: Sender[];
  onUpdated: () => Promise<void>;
}

export function SendersModal({
  isOpen,
  onClose,
  senders,
  onUpdated,
}: SendersModalProps) {
  const { showToast } = useToast();
  const [mode, setMode] = useState<'ethereal' | 'custom'>('ethereal');

  // Ethereal form
  const [name, setName] = useState('');
  const [hourlyLimit, setHourlyLimit] = useState('100');

  // Custom SMTP form (works on Render Free Tier with port 2525)
  const [customEmail, setCustomEmail] = useState('');
  const [smtpHost, setSmtpHost] = useState('sandbox.smtp.mailtrap.io');
  const [smtpPort, setSmtpPort] = useState('2525');
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPass, setSmtpPass] = useState('');

  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleGenerateEthereal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      showToast('Enter a sender display name', 'error');
      return;
    }

    setCreating(true);
    try {
      const { data } = await sendersApi.createEthereal({
        name: name.trim(),
        hourlyLimit: Number(hourlyLimit) || 100,
      });
      showToast(`Created Ethereal sender ${data.sender.email}`, 'success');
      setName('');
      await onUpdated();
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to create Ethereal sender'), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !customEmail.trim() || !smtpHost.trim() || !smtpUser.trim() || !smtpPass.trim()) {
      showToast('Fill in all SMTP fields', 'error');
      return;
    }

    setCreating(true);
    try {
      const { data } = await sendersApi.createManual({
        name: name.trim(),
        email: customEmail.trim(),
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 2525,
        smtpUser: smtpUser.trim(),
        smtpPass: smtpPass.trim(),
        hourlyLimit: Number(hourlyLimit) || 100,
      });
      showToast(`Added custom SMTP sender ${data.sender.email}`, 'success');
      setName('');
      setCustomEmail('');
      setSmtpUser('');
      setSmtpPass('');
      await onUpdated();
    } catch (err) {
      showToast(extractErrorMessage(err, 'Failed to add custom SMTP sender'), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleSetDefault = async (id: string) => {
    setBusyId(id);
    try {
      await sendersApi.setDefault(id);
      showToast('Default sender updated', 'success');
      await onUpdated();
    } catch (err) {
      showToast(extractErrorMessage(err), 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await sendersApi.remove(id);
      showToast('Sender removed', 'info');
      await onUpdated();
    } catch (err) {
      showToast(extractErrorMessage(err, 'Cannot delete sender with existing emails'), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Manage Email Senders" maxWidth="max-w-xl">
      {/* Mode Switcher */}
      <div className="mb-4 flex rounded-lg bg-gray-100 p-1 text-xs font-medium">
        <button
          type="button"
          onClick={() => setMode('ethereal')}
          className={`flex-1 rounded-md py-1.5 transition-colors cursor-pointer ${
            mode === 'ethereal' ? 'bg-white text-gray-900 shadow-2xs' : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Ethereal Auto-Generate (Port 587)
        </button>
        <button
          type="button"
          onClick={() => setMode('custom')}
          className={`flex-1 rounded-md py-1.5 transition-colors cursor-pointer ${
            mode === 'custom' ? 'bg-white text-gray-900 shadow-2xs' : 'text-gray-500 hover:text-gray-700'
          }`}
        >
          Custom SMTP (Port 2525 / Mailtrap)
        </button>
      </div>

      {mode === 'ethereal' ? (
        <form
          onSubmit={handleGenerateEthereal}
          className="mb-5 rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3"
        >
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
            Generate New Ethereal SMTP Account
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              placeholder="Sender Name (e.g. Sales Outreach)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sm:col-span-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
            <input
              type="number"
              min={1}
              max={10000}
              placeholder="Hourly Limit"
              value={hourlyLimit}
              onChange={(e) => setHourlyLimit(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" loading={creating}>
              <Plus className="h-3.5 w-3.5" />
              Generate Ethereal Sender
            </Button>
          </div>
        </form>
      ) : (
        <form
          onSubmit={handleCreateCustom}
          className="mb-5 rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-2.5"
        >
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">
            Add Custom SMTP Sender (Use Port 2525 on Render Free Tier)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              placeholder="Sender Name (e.g. Main Outreach)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
            <input
              type="email"
              placeholder="From Email (e.g. hello@reachinbox.demo)"
              value={customEmail}
              onChange={(e) => setCustomEmail(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              placeholder="SMTP Host"
              value={smtpHost}
              onChange={(e) => setSmtpHost(e.target.value)}
              className="sm:col-span-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
            <input
              type="number"
              placeholder="Port (2525)"
              value={smtpPort}
              onChange={(e) => setSmtpPort(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              type="text"
              placeholder="SMTP Username"
              value={smtpUser}
              onChange={(e) => setSmtpUser(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
            <input
              type="password"
              placeholder="SMTP Password"
              value={smtpPass}
              onChange={(e) => setSmtpPass(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
            <input
              type="number"
              min={1}
              max={10000}
              placeholder="Hourly Limit"
              value={hourlyLimit}
              onChange={(e) => setHourlyLimit(e.target.value)}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm focus:border-[#00A83E] focus:outline-none"
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" loading={creating}>
              <Plus className="h-3.5 w-3.5" />
              Add Custom Sender
            </Button>
          </div>
        </form>
      )}

      <div className="space-y-2.5">
        {senders.length === 0 ? (
          <div className="py-6 text-center text-xs text-gray-500">
            No senders yet. Generate an Ethereal sender or add a Custom SMTP sender above.
          </div>
        ) : (
          senders.map((sender) => (
            <div
              key={sender.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-gray-100 p-3.5 hover:border-gray-200"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#E7F6EC] text-[#00A83E]">
                  <Mail className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-gray-900">
                      {sender.name}
                    </span>
                    {sender.isDefault && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#E7F6EC] px-2 py-0.5 text-[11px] font-medium text-[#00A83E]">
                        <CheckCircle2 className="h-3 w-3" /> Default
                      </span>
                    )}
                  </div>
                  <div className="truncate text-xs text-gray-500">{sender.email}</div>
                  <div className="text-[11px] text-gray-400">
                    Limit: {sender.hourlyLimit}/hr · {sender.smtpHost}:{sender.smtpPort}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!sender.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busyId === sender.id}
                    onClick={() => handleSetDefault(sender.id)}
                  >
                    Set Default
                  </Button>
                )}
                <button
                  type="button"
                  disabled={busyId === sender.id}
                  onClick={() => handleDelete(sender.id)}
                  title="Delete sender"
                  className="rounded-lg p-2 text-gray-400 hover:bg-red-50 hover:text-red-500 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}