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
  const [name, setName] = useState('');
  const [hourlyLimit, setHourlyLimit] = useState('100');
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
    <Modal isOpen={isOpen} onClose={onClose} title="Manage Ethereal Senders" maxWidth="max-w-xl">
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

      <div className="space-y-2.5">
        {senders.length === 0 ? (
          <div className="py-6 text-center text-xs text-gray-500">
            No senders yet. Generate an Ethereal sender above to start scheduling emails.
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