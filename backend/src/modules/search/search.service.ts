import { eq, inArray } from 'drizzle-orm';
import { esClient } from '../../config/elasticsearch';
import { db } from '../../config/db';
import { emails, senders } from '../../db/schema';

export const EMAILS_INDEX = 'reachinbox_emails';

export interface IndexedEmailDoc {
  id: string;
  batchId: string;
  userId: string;
  senderId: string;
  senderName: string;
  senderEmail: string;
  recipientEmail: string;
  recipientName: string | null;
  subject: string;
  bodyText: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  etherealPreviewUrl: string | null;
  errorMessage: string | null;
  isStarred: boolean;
  createdAt: string;
}

export async function initElasticsearchIndex(): Promise<void> {
  try {
    const exists = await esClient.indices.exists({ index: EMAILS_INDEX });

    if (!exists) {
      await esClient.indices.create({
        index: EMAILS_INDEX,
        mappings: {
          properties: {
            id: { type: 'keyword' },
            batchId: { type: 'keyword' },
            userId: { type: 'keyword' },
            senderId: { type: 'keyword' },
            senderName: { type: 'text' },
            senderEmail: {
              type: 'text',
              fields: { keyword: { type: 'keyword' } },
            },
            recipientEmail: {
              type: 'text',
              fields: { keyword: { type: 'keyword' } },
            },
            recipientName: { type: 'text' },
            subject: { type: 'text' },
            bodyText: { type: 'text' },
            status: { type: 'keyword' },
            scheduledAt: { type: 'date' },
            sentAt: { type: 'date' },
            etherealPreviewUrl: { type: 'keyword' },
            errorMessage: { type: 'text' },
            isStarred: { type: 'boolean' },
            createdAt: { type: 'date' },
          },
        },
      });
      console.log(`🔍 Created Elasticsearch index "${EMAILS_INDEX}"`);
    }

    await backfillAllEmailsToEs();
  } catch (err) {
    console.warn(
      '⚠️ Elasticsearch init skipped (will not block email sending):',
      err instanceof Error ? err.message : err
    );
  }
}

function mapRowToDoc(row: {
  id: string;
  batchId: string;
  userId: string;
  senderId: string;
  senderName: string;
  senderEmail: string;
  recipientEmail: string;
  recipientName: string | null;
  subject: string;
  bodyText: string | null;
  status: string;
  scheduledAt: Date;
  sentAt: Date | null;
  etherealPreviewUrl: string | null;
  errorMessage: string | null;
  isStarred: boolean;
  createdAt: Date;
}): IndexedEmailDoc {
  return {
    id: row.id,
    batchId: row.batchId,
    userId: row.userId,
    senderId: row.senderId,
    senderName: row.senderName,
    senderEmail: row.senderEmail,
    recipientEmail: row.recipientEmail,
    recipientName: row.recipientName,
    subject: row.subject,
    bodyText: row.bodyText ?? '',
    status: row.status,
    scheduledAt: row.scheduledAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    etherealPreviewUrl: row.etherealPreviewUrl,
    errorMessage: row.errorMessage,
    isStarred: row.isStarred,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function indexEmailById(emailId: string): Promise<void> {
  try {
    const rows = await db
      .select({
        id: emails.id,
        batchId: emails.batchId,
        userId: emails.userId,
        senderId: emails.senderId,
        senderName: senders.name,
        senderEmail: senders.email,
        recipientEmail: emails.recipientEmail,
        recipientName: emails.recipientName,
        subject: emails.subject,
        bodyText: emails.bodyText,
        status: emails.status,
        scheduledAt: emails.scheduledAt,
        sentAt: emails.sentAt,
        etherealPreviewUrl: emails.etherealPreviewUrl,
        errorMessage: emails.errorMessage,
        isStarred: emails.isStarred,
        createdAt: emails.createdAt,
      })
      .from(emails)
      .innerJoin(senders, eq(emails.senderId, senders.id))
      .where(eq(emails.id, emailId))
      .limit(1);

    if (rows.length === 0) return;

    await esClient.index({
      index: EMAILS_INDEX,
      id: emailId,
      document: mapRowToDoc(rows[0]),
      refresh: true,
    });
  } catch (err) {
    console.warn(`⚠️ Failed to index email ${emailId} in ES:`, err instanceof Error ? err.message : err);
  }
}

export async function indexEmailsByIds(emailIds: string[]): Promise<void> {
  if (emailIds.length === 0) return;

  try {
    const rows = await db
      .select({
        id: emails.id,
        batchId: emails.batchId,
        userId: emails.userId,
        senderId: emails.senderId,
        senderName: senders.name,
        senderEmail: senders.email,
        recipientEmail: emails.recipientEmail,
        recipientName: emails.recipientName,
        subject: emails.subject,
        bodyText: emails.bodyText,
        status: emails.status,
        scheduledAt: emails.scheduledAt,
        sentAt: emails.sentAt,
        etherealPreviewUrl: emails.etherealPreviewUrl,
        errorMessage: emails.errorMessage,
        isStarred: emails.isStarred,
        createdAt: emails.createdAt,
      })
      .from(emails)
      .innerJoin(senders, eq(emails.senderId, senders.id))
      .where(inArray(emails.id, emailIds));

    if (rows.length === 0) return;

    const operations = rows.flatMap((row) => [
      { index: { _index: EMAILS_INDEX, _id: row.id } },
      mapRowToDoc(row),
    ]);

    await esClient.bulk({ operations, refresh: true });
  } catch (err) {
    console.warn('⚠️ Bulk ES indexing failed:', err instanceof Error ? err.message : err);
  }
}

export async function deleteEmailFromIndex(emailId: string): Promise<void> {
  try {
    await esClient.delete({
      index: EMAILS_INDEX,
      id: emailId,
      refresh: true,
    });
  } catch {
    // Ignore 404 if doc wasn't indexed
  }
}

export async function backfillAllEmailsToEs(): Promise<number> {
  const rows = await db
    .select({
      id: emails.id,
      batchId: emails.batchId,
      userId: emails.userId,
      senderId: emails.senderId,
      senderName: senders.name,
      senderEmail: senders.email,
      recipientEmail: emails.recipientEmail,
      recipientName: emails.recipientName,
      subject: emails.subject,
      bodyText: emails.bodyText,
      status: emails.status,
      scheduledAt: emails.scheduledAt,
      sentAt: emails.sentAt,
      etherealPreviewUrl: emails.etherealPreviewUrl,
      errorMessage: emails.errorMessage,
      isStarred: emails.isStarred,
      createdAt: emails.createdAt,
    })
    .from(emails)
    .innerJoin(senders, eq(emails.senderId, senders.id));

  if (rows.length === 0) return 0;

  const operations = rows.flatMap((row) => [
    { index: { _index: EMAILS_INDEX, _id: row.id } },
    mapRowToDoc(row),
  ]);

  await esClient.bulk({ operations, refresh: true });
  console.log(`🔍 Elasticsearch synced ${rows.length} email(s)`);
  return rows.length;
}

export async function searchEmailsInEs(params: {
  userId: string;
  query: string;
  status?: string;
  page: number;
  limit: number;
}): Promise<{ emails: IndexedEmailDoc[]; total: number; engine: 'elasticsearch' }> {
  const { userId, query, status, page, limit } = params;
  const trimmed = query.trim();

  const filter: Record<string, unknown>[] = [{ term: { userId } }];

  if (status === 'scheduled') {
    filter.push({ terms: { status: ['scheduled', 'rate_limited', 'processing'] } });
  } else if (status === 'sent') {
    filter.push({ term: { status: 'sent' } });
  } else if (status === 'failed') {
    filter.push({ term: { status: 'failed' } });
  }

  const must: Record<string, unknown>[] = [];
  if (trimmed.length > 0) {
    must.push({
      bool: {
        should: [
          {
            multi_match: {
              query: trimmed,
              fields: [
                'subject^3',
                'recipientName^2',
                'recipientEmail^2',
                'bodyText',
                'senderName',
                'senderEmail',
              ],
              fuzziness: 'AUTO',
            },
          },
          {
            multi_match: {
              query: trimmed,
              type: 'phrase_prefix',
              fields: ['subject^3', 'recipientName^2', 'recipientEmail^2', 'bodyText'],
            },
          },
          {
            wildcard: {
              'recipientEmail.keyword': {
                value: `*${trimmed.toLowerCase()}*`,
                case_insensitive: true,
              },
            },
          },
        ],
        minimum_should_match: 1,
      },
    });
  }

  const sortField = status === 'sent' ? 'sentAt' : 'scheduledAt';

  const result = await esClient.search<IndexedEmailDoc>({
    index: EMAILS_INDEX,
    from: (page - 1) * limit,
    size: limit,
    query: {
      bool: {
        filter,
        ...(must.length > 0 ? { must } : {}),
      },
    },
    sort: [{ [sortField]: { order: 'desc', unmapped_type: 'date' } }],
  });

  const hits = result.hits.hits
    .map((hit) => hit._source)
    .filter((doc): doc is IndexedEmailDoc => Boolean(doc));

  const total =
    typeof result.hits.total === 'number'
      ? result.hits.total
      : (result.hits.total?.value ?? hits.length);

  return { emails: hits, total, engine: 'elasticsearch' };
}