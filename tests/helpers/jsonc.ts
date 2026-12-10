// tests/helpers/jsonc.ts
//
// wrangler.jsonc is JSONC (// and /* */ comments), which JSON.parse rejects.
// Shared by every test that pins a wrangler.jsonc env-var split (e.g.
// APPLE_ALLOW_SANDBOX, GOOGLE_PLAY_ALLOW_TEST_PURCHASES) so there is one
// parser for all of them to trust, not one copy per guard that could drift.

// Strip // and /* */ comments from a JSONC document without touching string
// contents, so the result can be handed to JSON.parse.
export function stripJsonComments(src: string): string {
  let out = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i++;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}
