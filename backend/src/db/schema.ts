import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  index,
} from 'drizzle-orm/pg-core';

export const emailStatusEnum = pgEnum('email_status', [
  'scheduled',
  'processing',
  'sent',
  'failed',
  'rate_limited',
]);

// 1. Users (supports both Email/Password and Google OAuth)
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: text('password_hash'),
  googleId: varchar('google_id', { length: 255 }).unique(),
  avatarUrl: text('avatar_url'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 2. Senders (multiple Ethereal/SMTP accounts per user)
export const senders = pgTable(
  'senders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    smtpHost: varchar('smtp_host', { length: 255 }).notNull().default('smtp.ethereal.email'),
    smtpPort: integer('smtp_port').notNull().default(587),
    smtpUser: varchar('smtp_user', { length: 255 }).notNull(),
    smtpPass: varchar('smtp_pass', { length: 255 }).notNull(),
    hourlyLimit: integer('hourly_limit').notNull().default(100),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('senders_user_id_idx').on(table.userId)]
);

// 3. Email Batches (one Compose submission with shared settings & attachments)
export const emailBatches = pgTable(
  'email_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'restrict' }),
    subject: varchar('subject', { length: 500 }).notNull(),
    bodyHtml: text('body_html').notNull(),
    bodyText: text('body_text'),
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    delayBetweenSeconds: integer('delay_between_seconds').notNull().default(2),
    hourlyLimit: integer('hourly_limit').notNull().default(100),
    totalRecipients: integer('total_recipients').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('email_batches_user_id_idx').on(table.userId)]
);

// 4. Individual Scheduled/Sent Emails (1 row = 1 BullMQ job)
export const emails = pgTable(
  'emails',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => emailBatches.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id')
      .notNull()
      .references(() => senders.id, { onDelete: 'restrict' }),
    recipientEmail: varchar('recipient_email', { length: 320 }).notNull(),
    recipientName: varchar('recipient_name', { length: 255 }),
    subject: varchar('subject', { length: 500 }).notNull(),
    bodyHtml: text('body_html').notNull(),
    bodyText: text('body_text'),
    status: emailStatusEnum('status').notNull().default('scheduled'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    bullJobId: varchar('bull_job_id', { length: 255 }).unique(),
    idempotencyKey: varchar('idempotency_key', { length: 255 }).notNull().unique(),
    etherealMessageId: varchar('ethereal_message_id', { length: 500 }),
    etherealPreviewUrl: text('ethereal_preview_url'),
    errorMessage: text('error_message'),
    attemptCount: integer('attempt_count').notNull().default(0),
    isStarred: boolean('is_starred').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('emails_user_status_idx').on(table.userId, table.status),
    index('emails_sender_status_idx').on(table.senderId, table.status),
    index('emails_scheduled_at_idx').on(table.scheduledAt),
  ]
);

// 5. File Attachments (stored in DB as base64 so they survive restarts/deployments)
export const attachments = pgTable(
  'attachments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => emailBatches.id, { onDelete: 'cascade' }),
    filename: varchar('filename', { length: 255 }).notNull(),
    mimeType: varchar('mime_type', { length: 255 }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    contentBase64: text('content_base64').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('attachments_batch_id_idx').on(table.batchId)]
);

// 6. Slack OAuth Integrations (1 active connection per user)
export const slackIntegrations = pgTable('slack_integrations', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  teamId: varchar('team_id', { length: 255 }).notNull(),
  teamName: varchar('team_name', { length: 255 }),
  channelId: varchar('channel_id', { length: 255 }),
  channelName: varchar('channel_name', { length: 255 }),
  webhookUrl: text('webhook_url'),
  accessToken: text('access_token').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});