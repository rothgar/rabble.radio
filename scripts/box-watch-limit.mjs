// box-watch's corroboration for the LLM judge: does the bottom of a box's
// screen look like Claude Code stopped on a usage limit?
//
// The judge alone has twice read a working manager as stopped (#457, #635):
// the factory's own work talks about limits that reset (the weekly listen
// limit, the weekly show limit, the usage-limit ops issue), so "limit" and
// "reset" somewhere near the bottom is not enough. A real stop has both on one
// line, and the box is no longer working (no "esc to interrupt" hint).

export function hasLimitBanner(text, tailLines = 12) {
  const tail = text.trimEnd().split('\n').slice(-tailLines);
  if (tail.some((line) => /\besc to interrupt\b/i.test(line))) return false;
  return tail.some((line) => /\blimit\b[^\n]{0,80}\breset/i.test(line) || /\breset[^\n]{0,80}\blimit\b/i.test(line));
}
