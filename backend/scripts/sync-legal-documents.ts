import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

type Language = 'he' | 'en' | 'ru';
type DocKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
const languages: Language[] = ['he', 'en', 'ru'];
const docs: DocKey[] = ['terms_of_use', 'privacy_policy', 'accessibility_statement'];
const fileNames: Record<DocKey, string> = {
  terms_of_use: 'terms.md',
  privacy_policy: 'privacy.md',
  accessibility_statement: 'accessibility.md',
};
const version = process.env.BTIME_LEGAL_VERSION ?? '2026-12-29-v2';
const root = path.resolve(process.cwd(), '..', 'docs', 'legal', '2026-12-29');

function parseMarkdown(markdown: string): { title: string; body: string } {
  const lines = markdown.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const heading = lines.findIndex((line) => /^#\s+/.test(line));
  if (heading < 0) throw new Error('Legal markdown is missing its title heading');
  const title = lines[heading].replace(/^#\s+/, '').trim();
  const body = lines.slice(heading + 1)
    .filter((line, index, all) => !(index === 0 && /^\*\*(Last updated|Дата обновления|תאריך עדכון):/.test(line.trim())))
    .join('\n')
    .trim()
    .replace(/^###?\s+/gm, '')
    .replace(/^[-*]\s+/gm, '• ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\(mailto:[^)]+\)/g, '$1');
  if (!title || !body) throw new Error('Legal markdown has an empty title or body');
  return { title, body };
}

async function main() {
  if (!process.env.SUPERADMIN_DATABASE_URL) throw new Error('SUPERADMIN_DATABASE_URL is required');
  const documents: Record<DocKey, Record<Language, { title: string; body: string }>> = {
    terms_of_use: {} as Record<Language, { title: string; body: string }>,
    privacy_policy: {} as Record<Language, { title: string; body: string }>,
    accessibility_statement: {} as Record<Language, { title: string; body: string }>,
  };
  for (const doc of docs) {
    for (const language of languages) {
      const markdown = await readFile(path.join(root, language, fileNames[doc]), 'utf8');
      documents[doc][language] = parseMarkdown(markdown);
    }
  }

  const content = {
    defaultLanguage: 'he' as Language,
    version: { he: version, en: version, ru: version },
    // Hebrew is the approved source language. Translations remain unpublished
    // until explicitly reviewed and published through the existing admin flow.
    published: { he: true, en: false, ru: false },
    documents,
  };
  const pool = new pg.Pool({
    connectionString: process.env.SUPERADMIN_DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    max: 1,
  });
  try {
    await pool.query(
      `INSERT INTO public.platform_content (content_key, content)
       VALUES ('legal_documents', $1::jsonb)
       ON CONFLICT (content_key) DO UPDATE SET content = EXCLUDED.content, updated_at = now()`,
      [JSON.stringify(content)],
    );
    process.stdout.write(`Synced BTime legal documents version ${version}; Hebrew published, English and Russian saved as drafts.\\n`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\\n');
  process.exitCode = 1;
});
