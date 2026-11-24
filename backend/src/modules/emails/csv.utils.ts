import { parse } from 'csv-parse/sync';

export interface ParsedRecipient {
  email: string;
  name?: string;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseRecipientsFromCsv(buffer: Buffer): ParsedRecipient[] {
  const text = buffer.toString('utf-8').trim();
  if (!text) return [];

  const seen = new Set<string>();
  const recipients: ParsedRecipient[] = [];

  try {
    const records = parse(text, {
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
    }) as string[][];

    for (const row of records) {
      let foundEmail: string | null = null;
      let foundName: string | undefined;

      for (const cell of row) {
        const cleaned = cell.trim();
        if (!foundEmail && EMAIL_REGEX.test(cleaned)) {
          foundEmail = cleaned.toLowerCase();
        } else if (
          cleaned &&
          !cleaned.toLowerCase().includes('email') &&
          !cleaned.toLowerCase().includes('name') &&
          !foundName
        ) {
          foundName = cleaned;
        }
      }

      if (foundEmail && !seen.has(foundEmail)) {
        seen.add(foundEmail);
        recipients.push({ email: foundEmail, name: foundName });
      }
    }
  } catch {
    // Fallback: regex extract any valid emails from plain text/CSV
    const matches = text.match(/[^\s,;<>"]+@[^\s,;<>"]+\.[^\s,;<>"]+/g) ?? [];
    for (const match of matches) {
      const email = match.toLowerCase();
      if (EMAIL_REGEX.test(email) && !seen.has(email)) {
        seen.add(email);
        recipients.push({ email });
      }
    }
  }

  return recipients;
}

export function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}