import { describe, expect, it } from 'vitest';
import en from '../../messages/en.json';
import ja from '../../messages/ja.json';

type Tree = { [key: string]: string | Tree };

/** Every leaf's dot path, e.g. `Footer.about`. */
function leafPaths(tree: Tree, prefix = ''): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') paths.push(path);
    else paths.push(...leafPaths(value, path));
  }
  return paths.sort();
}

describe('messages/en.json and messages/ja.json', () => {
  it('declare exactly the same keys', () => {
    const enKeys = leafPaths(en as Tree);
    const jaKeys = leafPaths(ja as Tree);
    expect(jaKeys.filter((k) => !enKeys.includes(k)), 'ja.json has keys en.json lacks').toEqual([]);
    expect(enKeys.filter((k) => !jaKeys.includes(k)), 'en.json has keys ja.json lacks').toEqual([]);
  });

  it('has no empty message', () => {
    for (const [file, tree] of [['en.json', en] as const, ['ja.json', ja] as const]) {
      for (const path of leafPaths(tree as Tree)) {
        const value = path.split('.').reduce<unknown>(
          (acc, part) => (acc as Tree)[part],
          tree
        );
        expect(typeof value === 'string' && value.trim().length > 0, `${file}:${path}`).toBe(true);
      }
    }
  });

  it('keeps every interpolation placeholder the same on both sides', () => {
    // Matches a plain `{name}` and an ICU `{name, plural, one {# x} other {# y}}` /
    // `{name, select, ...}` alike: both start with `{` + the argument name, so
    // matching just that much (not the whole, possibly nested, braced body)
    // is enough to compare argument names across locales without a full ICU parser.
    const placeholders = (s: string): string[] => [...new Set([...s.matchAll(/\{(\w+)/g)].map((m) => m[1]))].sort();
    for (const path of leafPaths(en as Tree)) {
      const get = (tree: Tree): string => {
        const value = path.split('.').reduce<unknown>((acc, part) => (acc as Tree)[part], tree);
        return value as string;
      };
      expect(placeholders(get(ja as Tree)), path).toEqual(placeholders(get(en as Tree)));
    }
  });
});
