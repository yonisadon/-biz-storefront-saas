import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { compareLegalDocuments } from './legal-documents-comparison.js';

type Language = 'he' | 'en' | 'ru';
type DocKey = 'terms_of_use' | 'privacy_policy' | 'accessibility_statement';
type LegalText = { title: string; body: string };
type LegalContent = {
  defaultLanguage: Language;
  version: Record<Language, string>;
  published: Record<Language, boolean>;
  documents: Record<DocKey, Record<Language, LegalText>>;
};

const languages: Language[] = ['he', 'en', 'ru'];
const docs: DocKey[] = ['terms_of_use', 'privacy_policy', 'accessibility_statement'];
const fileNames: Record<DocKey, string> = {
  terms_of_use: 'terms.md',
  privacy_policy: 'privacy.md',
  accessibility_statement: 'accessibility.md',
};
const version = process.env.BTIME_LEGAL_VERSION ?? new Date().toISOString().slice(0, 10);
const root = path.resolve(process.cwd(), '..', 'docs', 'legal', '2026-12-29');

function parseMarkdown(markdown: string): LegalText {
  const lines = markdown.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const heading = lines.findIndex((line) => /^#\s+/.test(line));
  if (heading < 0) throw new Error('Legal markdown is missing its title heading');
  const title = lines[heading].replace(/^#\s+/, '').trim();
  const body = lines.slice(heading + 1)
    .filter((line) => !/^\*\*(Last updated|Дата обновления|תאריך עדכון):/.test(line.trim()))
    .join('\n')
    .trim()
    .replace(/^###?\s+/gm, '')
    .replace(/^[-*]\s+/gm, '• ')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\(mailto:[^)]+\)/g, '$1');
  if (!title || !body) throw new Error('Legal markdown has an empty title or body');
  return { title, body };
}

function validateContent(content: LegalContent): void {
  if (!languages.includes(content.defaultLanguage)) throw new Error('Invalid existing defaultLanguage');
  if (!version.trim() || version.length > 64) throw new Error('BTIME_LEGAL_VERSION must contain 1–64 characters');
  for (const language of languages) {
    if (content.version[language] !== version) throw new Error('All languages must share the same release version');
    if (!content.published[language]) throw new Error(`All approved translations must be published; ${language} is not published`);
    for (const document of docs) {
      const text = content.documents[document][language];
      if (!text.title.trim() || !text.body.trim()) {
        throw new Error(`Incomplete legal document: ${document}/${language}`);
      }
    }
  }
  if (!content.published[content.defaultLanguage]) {
    throw new Error('The configured default legal language must be published');
  }
}

function documentContentChanged(previous: LegalContent, next: LegalContent): boolean {
  return docs.some((document) => languages.some((language) => {
    const before = previous.documents?.[document]?.[language];
    const after = next.documents[document][language];
    return (before?.title ?? '') !== after.title || (before?.body ?? '') !== after.body;
  }));
}

async function main() {
  const documents = Object.fromEntries(docs.map((doc) => [doc, {}])) as LegalContent['documents'];
  for (const doc of docs) {
    for (const language of languages) {
      const markdown = await readFile(path.join(root, language, fileNames[doc]), 'utf8');
      documents[doc][language] = parseMarkdown(markdown);
    }
  }

  if (process.argv.includes('--compare-registry')) {
    const connectionString = process.env.LEGAL_REGISTRY_READONLY_DATABASE_URL;
    if (!connectionString) {
      throw new Error('LEGAL_REGISTRY_READONLY_DATABASE_URL is required for the read-only Registry comparison');
    }
    const pool = new pg.Pool({
      connectionString,
      ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
      max: 1,
    });
    try {
      const result = await pool.query(
        "SELECT content FROM public.platform_content WHERE content_key = 'legal_documents' LIMIT 1",
      );
      const registryContent = result.rows[0]?.content as LegalContent | undefined;
      if (!registryContent?.documents) {
        throw new Error('The existing legal_documents Registry record or its documents field was not found');
      }
      const issues = compareLegalDocuments(documents, registryContent.documents);
      if (issues.length > 0) {
        process.stderr.write(`Legal Git/Registry comparison found ${issues.length} mismatch(es):\\n`);
        for (const issue of issues) {
          const source = issue.source.replace(/\\s+/g, ' ').slice(0, 180);
          const registry = issue.registry.replace(/\\s+/g, ' ').slice(0, 180);
          process.stderr.write(`- ${issue.document}/${issue.language} ${issue.field}: Git="${source}" | Registry="${registry}"\\n`);
        }
        throw new Error('Legal document comparison failed; Registry was not modified');
      }
      const versions = registryContent.version
        ? Object.entries(registryContent.version).map(([language, value]) => `${language}=${value}`).join(', ')
        : 'not recorded';
      process.stdout.write(`All 9 legal title/body pairs match Registry (formatting and update-date differences normalized). Registry versions: ${versions}. Read-only; no database changes.\\n`);
    } finally {
      await pool.end();
    }
    return;
  }

  if (process.argv.includes('--dry-run')) {
    // Dry-run validates all nine source documents and never connects to Registry.
    for (const language of languages) {
      for (const doc of docs) {
        if (!documents[doc][language].title || !documents[doc][language].body) {
          throw new Error(`Incomplete legal document: ${doc}/${language}`);
        }
      }
    }
    process.stdout.write(`Validated all 9 legal source documents; release version ${version}. No database was changed.\n`);
    return;
  }
  if (!process.env.SUPERADMIN_DATABASE_URL) {
    throw new Error('SUPERADMIN_DATABASE_URL is required (or use --dry-run to validate source files only)');
  }

  const pool = new pg.Pool({
    connectionString: process.env.SUPERADMIN_DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    max: 1,
  });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        "SELECT content FROM public.platform_content WHERE content_key = 'legal_documents' FOR UPDATE",
      );
      const previous = result.rows[0]?.content as LegalContent | undefined;
      if (!previous) throw new Error('Existing legal_documents Registry record was not found; refusing to create a new record implicitly');

      const next: LegalContent = {
        defaultLanguage: previous.defaultLanguage,
        version: { he: version, en: version, ru: version },
        published: { he: true, en: true, ru: true },
        documents,
      };
      validateContent(next);
      if (documentContentChanged(previous, next) && languages.some((language) => previous.version?.[language] === version)) {
        throw new Error('Legal content changed but the release version did not; choose a new BTIME_LEGAL_VERSION');
      }

      await client.query(
        `UPDATE public.platform_content
            SET content = $1::jsonb, updated_at = now()
          WHERE content_key = 'legal_documents'`,
        [JSON.stringify(next)],
      );
      await client.query('COMMIT');
      process.stdout.write(`Synced all 9 legal documents at version ${version}; preserved default language ${next.defaultLanguage}; all three languages published.\n`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
});
