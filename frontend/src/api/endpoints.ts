import { apiClient } from './client';
import type {
  EmailItem,
  EmailStats,
  EmailTab,
  Pagination,
  ParsedRecipient,
  Sender,
  SlackStatus,
  User,
} from '../types';

// Auth
export const authApi = {
  register: (payload: { name: string; email: string; password: string }) =>
    apiClient.post<{ user: User; token: string }>('/auth/register', payload),

  login: (payload: { email: string; password: string }) =>
    apiClient.post<{ user: User; token: string }>('/auth/login', payload),

  me: () => apiClient.get<{ user: User; slack: SlackStatus }>('/auth/me'),

  logout: () => apiClient.post('/auth/logout'),
};

// Senders
export const sendersApi = {
  list: () => apiClient.get<{ senders: Sender[] }>('/senders'),

  createEthereal: (payload: { name: string; hourlyLimit?: number }) =>
    apiClient.post<{ sender: Sender; etherealWebUrl: string }>('/senders/ethereal', payload),

  createManual: (payload: {
    name: string;
    email: string;
    smtpHost: string;
    smtpPort: number;
    smtpUser: string;
    smtpPass: string;
    hourlyLimit?: number;
  }) => apiClient.post<{ sender: Sender }>('/senders', payload),

  setDefault: (id: string) => apiClient.patch<{ sender: Sender }>(`/senders/${id}/default`),

  remove: (id: string) => apiClient.delete(`/senders/${id}`),
};

// Emails
export const emailsApi = {
  stats: () => apiClient.get<EmailStats>('/emails/stats'),

  list: (params: { status: EmailTab; page?: number; limit?: number }) =>
    apiClient.get<{ emails: EmailItem[]; pagination: Pagination }>('/emails', { params }),

  search: (params: { q: string; status?: EmailTab | 'all'; page?: number; limit?: number }) =>
    apiClient.get<{ emails: EmailItem[]; engine: string; pagination: Pagination }>(
      '/emails/search',
      { params }
    ),

  getById: (id: string) => apiClient.get<{ email: EmailItem }>(`/emails/${id}`),

  parseCsv: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post<{ count: number; recipients: ParsedRecipient[] }>(
      '/emails/parse-csv',
      formData
    );
  },

  schedule: (formData: FormData) =>
    apiClient.post<{
      message: string;
      batch: { id: string; totalRecipients: number; attachmentCount: number };
    }>('/emails/schedule', formData),

  toggleStar: (id: string) =>
    apiClient.patch<{ email: { id: string; isStarred: boolean } }>(`/emails/${id}/star`),

  remove: (id: string) => apiClient.delete(`/emails/${id}`),

  fetchAttachmentBlob: (emailId: string, attachmentId: string) =>
    apiClient.get<Blob>(`/emails/${emailId}/attachments/${attachmentId}`, {
      responseType: 'blob',
    }),
};

// Slack
export const slackApi = {
  status: () => apiClient.get<SlackStatus>('/slack/status'),
  getAuthUrl: () => apiClient.get<{ url: string }>('/slack/auth-url'),
  sendTest: () => apiClient.post<{ message: string; channel?: string }>('/slack/test'),
  disconnect: () => apiClient.delete('/slack/disconnect'),
};