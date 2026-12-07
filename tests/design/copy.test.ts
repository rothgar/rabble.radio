// tests/design/copy.test.ts
//
// Guard against #368 (don't emphasize Bluesky): hosts and listeners can sign
// in through Bluesky, Blacksky or Eurosky, so copy that singles out Bluesky
// is wrong for the others. The platform name stays only on the sign-in
// control and on a label or link that points straight at a real Bluesky
// destination (DESIGN.md's Voice & Content Strategy). Everything else here
// is an explicit allowlist of the few remaining, deliberate mentions; a new
// one needs the same judgment call, not just an entry added to make this
// pass.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const root = join(__dirname, '..', '..');

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      out.push(...walkSourceFiles(p));
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const LITERAL_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.TemplateHead,
  ts.SyntaxKind.TemplateMiddle,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.JsxText,
]);

interface Mention {
  // Keyed by file + literal text, not line, so an unrelated edit that
  // shifts a line number elsewhere in the file can't turn an allowlisted
  // mention into a false "new offender".
  key: string;
  where: string;
}

function findBlueskyMentions(file: string): Mention[] {
  const relative = file.slice(root.length + 1);
  const source = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(
    relative,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const mentions: Mention[] = [];

  function visit(node: ts.Node): void {
    if (LITERAL_KINDS.has(node.kind)) {
      // Module specifiers (`import … from '@/lib/bluesky-typeahead'`) are
      // code, not copy: skip them rather than allowlisting every import.
      const isModuleSpecifier =
        (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) &&
        node.parent.moduleSpecifier === node;
      // A `t('signInWithBluesky')` call's first argument is a message *key*
      // (an identifier that happens to contain the word), not copy — the
      // actual English/Japanese text it names lives in messages/*.json and
      // is checked by findBlueskyMentionsInMessages below.
      const isTranslationKeyArgument =
        ts.isCallExpression(node.parent) &&
        node.parent.expression.getText(sourceFile) === 't' &&
        node.parent.arguments[0] === node;
      if (!isModuleSpecifier && !isTranslationKeyArgument) {
        const text = node.kind === ts.SyntaxKind.JsxText ? node.getText(sourceFile) : (node as ts.LiteralLikeNode).text;
        if (/bluesky/i.test(text)) {
          const trimmed = text.trim();
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          mentions.push({ key: `${relative} ${trimmed}`, where: `${relative}:${line + 1} ${trimmed}` });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return mentions;
}

type MessageTree = { [key: string]: string | MessageTree };

/** Same check as findBlueskyMentions, over the English and Japanese message files (issue #497). */
function findBlueskyMentionsInMessages(file: string): Mention[] {
  const relative = file.slice(root.length + 1);
  const tree = JSON.parse(readFileSync(file, 'utf8')) as MessageTree;
  const mentions: Mention[] = [];
  function visit(node: MessageTree, path: string): void {
    for (const [k, v] of Object.entries(node)) {
      const next = path ? `${path}.${k}` : k;
      if (typeof v === 'string') {
        if (/bluesky/i.test(v)) mentions.push({ key: `${relative} ${next}`, where: `${relative} ${next}: ${v}` });
      } else {
        visit(v, next);
      }
    }
  }
  visit(tree, '');
  return mentions;
}

// Each entry is `<file> <literal text>` for one of the mentions
// `findBlueskyMentions` reports: the sign-in control itself, and
// labels/ids that name a real bsky.app destination (DESIGN.md's Voice &
// Content Strategy). For messages/*.json, the entry is `<file> <message key>`.
const WEB_ALLOWLIST = new Set<string>([
  'src/app/login/page.tsx Bluesky',
  'src/app/login/page.tsx /api/auth/bluesky',
  'src/components/ShareButtons.tsx share-bluesky-button',
  'src/components/ShareEntry.tsx share-entry-bluesky',
  'messages/en.json LoginPage.signInWithBluesky',
  'messages/ja.json LoginPage.signInWithBluesky',
  'messages/en.json AudienceBubbles.onBluesky',
  'messages/ja.json AudienceBubbles.onBluesky',
  'messages/en.json HostPage.viewOnBluesky',
  'messages/ja.json HostPage.viewOnBluesky',
  'src/app/hosts/[handle]/page.tsx host-bluesky-link',
  'messages/en.json ShareEntry.shareOnBluesky',
  'messages/ja.json ShareEntry.shareOnBluesky',
  'messages/en.json ShareEntry.copyLinkOrShareOnBluesky',
  'messages/ja.json ShareEntry.copyLinkOrShareOnBluesky',
]);

describe('user-facing copy does not name Bluesky', () => {
  const files = [...walkSourceFiles(join(root, 'src', 'app')), ...walkSourceFiles(join(root, 'src', 'components'))];

  it('found source files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it('web copy', () => {
    const offenders = files
      .flatMap(findBlueskyMentions)
      .filter(({ key }) => !WEB_ALLOWLIST.has(key))
      .map(({ where }) => where);
    expect(offenders).toEqual([]);
  });

  it('web copy (messages/*.json)', () => {
    const offenders = [
      join(root, 'messages', 'en.json'),
      join(root, 'messages', 'ja.json'),
    ]
      .flatMap(findBlueskyMentionsInMessages)
      .filter(({ key }) => !WEB_ALLOWLIST.has(key))
      .map(({ where }) => where);
    expect(offenders).toEqual([]);
  });

  it('Android strings.xml', () => {
    const xml = readFileSync(join(root, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');
    const offenders: string[] = [];
    for (const match of xml.matchAll(/<string name="([^"]+)">(.*?)<\/string>/gs)) {
      const [, name, value] = match;
      if (/bluesky/i.test(value) && name !== 'login_title') {
        offenders.push(`${name}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('iOS Localizable.xcstrings', () => {
    const catalog = JSON.parse(readFileSync(join(root, 'ios', 'Rabble', 'Localizable.xcstrings'), 'utf8'));
    const offenders = Object.keys(catalog.strings).filter((key) => /bluesky/i.test(key) && key !== 'Sign in with Bluesky');
    expect(offenders).toEqual([]);
  });
});

// #379: the empty on-stage seat reads "Call in" (call-in-radio vocabulary),
// not "Open seat", on both native clients. Web has no seat placeholder.
describe('empty stage seat reads "Call in"', () => {
  it('Android strings.xml', () => {
    const xml = readFileSync(join(root, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml'), 'utf8');
    expect(xml).toMatch(/<string name="show_call_in">Call in<\/string>/);
    expect(xml).not.toMatch(/Open seat/);
  });

  it('iOS Localizable.xcstrings', () => {
    const catalog = JSON.parse(readFileSync(join(root, 'ios', 'Rabble', 'Localizable.xcstrings'), 'utf8'));
    expect(Object.keys(catalog.strings)).toContain('Call in');
    expect(Object.keys(catalog.strings)).not.toContain('Open seat');

    const showView = readFileSync(join(root, 'ios', 'Rabble', 'Views', 'ShowView.swift'), 'utf8');
    expect(showView).toMatch(/Text\("Call in"\)/);
    expect(showView).not.toMatch(/Open seat/);
  });
});
