import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The iOS app ships a string catalog (ios/Rabble/Localizable.xcstrings) so
 * SwiftUI's label forms (Text, Button, …) can be localized: a literal passed
 * directly to one of them is already a LocalizedStringKey lookup against the
 * catalog, no rewrite needed. What *does* need a rewrite is anything that
 * reaches one of those forms as a plain `String` — a stored property, a
 * ternary mixed with dynamic data, a `?? "fallback"` — because that takes the
 * verbatim, non-localizing overload instead. See ios/README.md for why the
 * app cannot be built or screenshotted off macOS: these checks read the
 * sources instead, the way the universal-build test reads the project files.
 */

const root = join(__dirname, '..', '..');
const ios = (...parts: string[]) => join(root, 'ios', ...parts);

const swiftFiles = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.swift'))
    .map((name) => ({ name, source: readFileSync(join(dir, name), 'utf8') }));

const scannedFiles = [
  ...swiftFiles(ios('Rabble', 'Views')),
  ...swiftFiles(ios('Rabble')).filter(({ name }) => name === 'Theme.swift' || name === 'Reminders.swift'),
];

describe('iOS app strings', () => {
  it('ships a string catalog with the app copy as keys', () => {
    const raw = readFileSync(ios('Rabble', 'Localizable.xcstrings'), 'utf8');
    const catalog = JSON.parse(raw);
    expect(catalog.sourceLanguage).toBe('en');
    // A floor, not an exact count: catches the catalog going stale/stubbed
    // out, not every single future addition.
    expect(Object.keys(catalog.strings).length).toBeGreaterThan(100);
  });

  it('keeps Pill and SectionLabel typed as Text, not String', () => {
    // Both are reused for literal UI copy (catalog-backed) and for data (a
    // show's tags): typing the parameter `Text` forces every call site to
    // say which with Text("literal") vs Text(verbatim:), instead of silently
    // losing localization the moment someone passes a plain String through.
    const theme = readFileSync(ios('Rabble', 'Theme.swift'), 'utf8');
    for (const name of ['Pill', 'SectionLabel']) {
      const match = theme.match(new RegExp(`struct ${name}: View \\{\\s*(?:///[^\\n]*\\n\\s*)*let text: (\\S+)`));
      expect(match, `${name}'s text property not found`).toBeTruthy();
      expect(match![1], `${name}.text should be Text, not ${match![1]}`).toBe('Text');
    }
  });

  it('never passes a bare string literal to Pill or SectionLabel', () => {
    // A regression guard for the above: every call site must wrap its
    // argument in Text(...) (or Text(verbatim:)) rather than a raw literal.
    const offenders = scannedFiles
      .flatMap(({ name, source }) =>
        source
          .split('\n')
          .map((line, index) => ({ where: `${name}:${index + 1}`, line }))
          .filter(({ line }) => /\b(?:Pill|SectionLabel)\(text: "/.test(line)),
      )
      .map(({ where, line }) => `${where} ${line.trim()}`);
    expect(offenders).toEqual([]);
  });

  it('never builds label-form copy by concatenating a string literal', () => {
    // `"literal" + dynamic` (or the reverse) forces the combined expression
    // to plain String, which takes Text's verbatim initializer instead of
    // the LocalizedStringKey one — silently dropping the literal out of the
    // catalog lookup. Every instance of this in the app so far has been a
    // mistake, not an intentional one, so flag the pattern outright.
    const offenders = scannedFiles
      .flatMap(({ name, source }) =>
        source
          .split('\n')
          .map((line, index) => ({ where: `${name}:${index + 1}`, line }))
          .filter(({ line }) => /"[^"]*"\s*\+|\+\s*"[^"]*"/.test(line)),
      )
      .map(({ where, line }) => `${where} ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});
