export interface User {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  createdAt?: string;
}

export interface SlackStatus {
  connected: boolean;
  teamName?: string | null;
  channelName?: string | null;
  updatedAt?: string;
}

export interface Sender {
  id: string;
  name: string;
  email: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  hourlyLimit: number;
  isDefault: boolean;
  createdAt: string;
}

export type EmailStatus =
  | 'scheduled'
  | 'processing'
  | 'sent'
  | 'failed'
  | 'rate_limited';

export type EmailTab = 'scheduled' | 'sent' | 'failed';

export interface EmailAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EmailItem {
  id: string;
  batchId: string;
  senderId: string;
  senderName: string;
  senderEmail: string;
  recipientEmail: string;
  recipientName: string | null;
  subject: string;
  bodyText: string | null;
  bodyHtml?: string;
  status: EmailStatus;
  scheduledAt: string;
  sentAt: string | null;
  bullJobId?: string | null;
  etherealMessageId?: string | null;
  etherealPreviewUrl: string | null;
  errorMessage: string | null;
  attemptCount?: number;
  isStarred: boolean;
  createdAt: string;
  attachments?: EmailAttachment[];
}

export interface EmailStats {
  emails: {
    scheduled: number;
    sent: number;
    failed: number;
    breakdown: Record<string, number>;
  };
  queue: {
    waiting?: number;
    delayed?: number;
    active?: number;
    completed?: number;
    failed?: number;
  };
}

export interface ParsedRecipient {
  email: string;
  name?: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
}