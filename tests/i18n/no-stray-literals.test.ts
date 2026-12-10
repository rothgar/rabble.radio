import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';

// tests/i18n/no-stray-literals.test.ts
//
// Issue #497: "a component still renders a user-facing literal outside the
// message files" must fail a test. This walks every src/app and
// src/components .tsx file's AST (not a regex over source text, so JSX
// expressions and comments can't fool it) for JSX text and the handful of
// JSX attributes that are themselves shown to a person, and flags any with
// two or more Latin letters in a row — long enough to be a word, short
// enough not to miss a real one, too short to be the data-driven content
// (handles, counts, ISO strings) this intentionally lets through.

const root = join(__dirname, '..', '..');
const roots = ['src/app', 'src/components'];

/** Attributes a person reads, as opposed to a `data-testid` or a `className`. */
const USER_FACING_ATTRS = new Set(['alt', 'aria-label', 'title', 'placeholder']);

/**
 * file → allowed literal text, for the handful of cases that are not user
 * copy: a stylised logo glyph, a unit suffix, punctuation-only separators.
 * Add to this only for a literal that genuinely isn't prose shown to a
 * reader — never to silence a translation that hasn't been done yet.
 */
const ALLOW: Record<string, string[]> = {
  'src/components/ui/Logo.tsx': ['R'],
  // The generated cover's wordmark is brand text, not translatable prose.
  'src/app/podcast/[handle]/show/[id]/artwork/route.tsx': ['rabble', 'radio'],
};

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...listFiles(full));
    else if (entry.endsWith('.tsx')) out.push(full);
  }
  return out;
}

const files = roots.flatMap((r) => listFiles(join(root, r)));

type Finding = { file: string; line: number; text: string };

function hasWord(text: string): boolean {
  return /[A-Za-z]{2,}/.test(text);
}

function scan(file: string): Finding[] {
  const source = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const rel = relative(root, file);
  const allowed = new Set(ALLOW[rel] ?? []);
  const findings: Finding[] = [];

  const lineOf = (pos: number): number => sourceFile.getLineAndCharacterOfPosition(pos).line + 1;

  function visit(node: ts.Node): void {
    if (ts.isJsxText(node)) {
      const text = node.text.trim().replace(/\s+/g, ' ');
      if (text && hasWord(text) && !allowed.has(text)) {
        findings.push({ file: rel, line: lineOf(node.getStart(sourceFile)), text });
      }
    } else if (ts.isJsxAttribute(node)) {
      const name = node.name.getText(sourceFile);
      if (
        USER_FACING_ATTRS.has(name) &&
        node.initializer &&
        ts.isStringLiteral(node.initializer)
      ) {
        const text = node.initializer.text.trim();
        if (text && hasWord(text) && !allowed.has(text)) {
          findings.push({ file: rel, line: lineOf(node.getStart(sourceFile)), text: `${name}="${text}"` });
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return findings;
}

describe('no stray user-facing literals outside the message files', () => {
  it.each(files.map((f) => [relative(root, f), f] as const))('%s', (_rel, file) => {
    const findings = scan(file);
    expect(findings, JSON.stringify(findings, null, 2)).toEqual([]);
  });
});
