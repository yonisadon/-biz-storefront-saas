import assert from "node:assert/strict";
import test from "node:test";
import { compareLegalDocuments, normalizeLegalText } from "../scripts/legal-documents-comparison.js";

test("normalizes formatting-only differences without changing wording", () => {
  assert.equal(
    normalizeLegalText("# Title\\n\\n**Last updated: 2026-12-31**\\n\\n1. First item\\n- **Second item**"),
    "Title First item Second item",
  );
});

test("reports title and body drift by document and language", () => {
  const source = {
    terms_of_use: {
      he: { title: "תנאי שימוש BTime", body: "הטקסט המעודכן" },
    },
  };
  const registry = {
    terms_of_use: {
      he: { title: "תנאי שימוש ישנים", body: "הטקסט הישן" },
    },
  };
  const issues = compareLegalDocuments(source, registry);
  assert.deepEqual(issues.map(({ field }) => field), ["title", "body"]);
  assert.equal(issues[0].language, "he");
  assert.equal(issues[0].document, "terms_of_use");
});

test("ignores update-date and list-formatting differences", () => {
  const source = {
    privacy_policy: {
      en: { title: "Privacy Policy", body: "**Last updated: 2026-12-31**\\n\\n- One\\n- Two" },
    },
  };
  const registry = {
    privacy_policy: {
      en: { title: "Privacy Policy", body: "Last updated: 2026-12-29\\n1. One\\n2. Two" },
    },
  };
  assert.deepEqual(compareLegalDocuments(source, registry), []);
});

test("reports missing Registry language entries", () => {
  const issues = compareLegalDocuments(
    { accessibility_statement: { ru: { title: "Заявление", body: "Текст" } } },
    {},
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].registry, "Document is missing from Registry");
});
