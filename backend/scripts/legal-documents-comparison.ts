export type LegalTextForComparison = { title: string; body: string };
export type LegalDocumentsForComparison = Record<string, Record<string, LegalTextForComparison>>;

export type LegalComparisonIssue = {
  document: string;
  language: string;
  field: "title" | "body";
  source: string;
  registry: string;
};

export function normalizeLegalText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\\r\\n?/g, "\\n")
    .split("\\n")
    .map((line) => line.trim()
      .replace(/^#{1,6}\\s+/, "")
      .replace(/^\\s*(?:[-*•]|\\d+[.)])\\s+/, "")
      .replace(/\\*\\*(.*?)\\*\\*/g, "$1")
      .replace(/\\[([^\\]]+)\\]\\(mailto:[^)]+\\)/g, "$1"))
    .filter((line) => line.length > 0 && !/^(?:\\*\\*)?(?:Last updated|Дата обновления|תאריך עדכון):/i.test(line))
    .join(" ")
    .replace(/\\s+/g, " ")
    .trim();
}

export function compareLegalDocuments(
  source: LegalDocumentsForComparison,
  registry: LegalDocumentsForComparison,
): LegalComparisonIssue[] {
  const issues: LegalComparisonIssue[] = [];
  for (const document of Object.keys(source)) {
    for (const language of Object.keys(source[document] ?? {})) {
      const expected = source[document][language];
      const actual = registry?.[document]?.[language];
      if (!actual) {
        issues.push({
          document, language, field: "body",
          source: "Document is present in Git source",
          registry: "Document is missing from Registry",
        });
        continue;
      }
      if (normalizeLegalText(expected.title) !== normalizeLegalText(actual.title)) {
        issues.push({ document, language, field: "title", source: expected.title, registry: actual.title });
      }
      if (normalizeLegalText(expected.body) !== normalizeLegalText(actual.body)) {
        issues.push({ document, language, field: "body", source: expected.body, registry: actual.body });
      }
    }
  }
  return issues;
}
