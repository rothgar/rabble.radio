// scripts/box-watch-reset.mjs — the pure part of box-watch's reset-time
// parsing (scripts/box-watch.mjs): turn the reset text Claude Code's limit
// banner shows ("Dec 7, 5pm (UTC)", "10:50pm (UTC)", "Mon 12:00am
// (America/Los_Angeles)", "3pm") into the epoch ms of that moment.
//
// A date-bearing reset ("Dec 7, 5pm (UTC)") was parsed a day early (#668):
// the month and day were dropped, and a parenthesised zone with no slash
// ("(UTC)") was not read as a zone at all, so the time fell back to the
// box's own timezone.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const RESET_RE =
  /(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*\s+)?(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z_]+)?)\))?/i;

// The UTC instant whose wall clock in `zone` reads year-month-day hour:minute
// (month 0-based). Converges in a couple of passes even across a DST change.
function zonedToUtc(year, month, day, hour, minute, zone) {
  const want = Date.UTC(year, month, day, hour, minute);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  let ts = want;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
    const gotHour = Number(p.hour) === 24 ? 0 : Number(p.hour);
    const got = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), gotHour, Number(p.minute));
    const diff = want - got;
    if (diff === 0) break;
    ts += diff;
  }
  return ts;
}

/**
 * "3:45pm", "3pm", "Mon 12:00am", "1:50am (Asia/Tokyo)", "Dec 7, 5pm (UTC)" ->
 * epoch ms of the next such moment on or after `now`.
 * @param {string|null|undefined} text
 * @param {Date} [now]
 * @returns {number|null}
 */
export function parseReset(text, now = new Date()) {
  if (!text) return null;
  const m = text.match(RESET_RE);
  if (!m) return null;
  const [, wd, mon, day, hh, mm, ap, tz] = m;
  let hour = Number(hh) % 12;
  if (ap?.toLowerCase() === 'pm') hour += 12;
  if (!ap && Number(hh) === 24) hour = 0;
  if (!ap && Number(hh) > 12) hour = Number(hh);
  const minute = Number(mm ?? 0);
  const zone = tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const wall = (d) => Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));

  if (mon) {
    const month = MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
    const year = Number(wall(now).year);
    let ts = zonedToUtc(year, month, Number(day), hour, minute, zone);
    if (ts < now.getTime() - 86400000) ts = zonedToUtc(year + 1, month, Number(day), hour, minute, zone);
    return ts;
  }

  // No date given: walk forward minute by minute from now until the wall
  // clock in `zone` reads hh:mm (and the weekday, if given); at most 8 days.
  const want = { hour: String(hour).padStart(2, '0'), minute: String(minute).padStart(2, '0') };
  for (let t = Math.ceil(now.getTime() / 60000) * 60000, end = t + 8 * 86400000; t < end; t += 60000) {
    const w = wall(new Date(t));
    if ((w.hour === want.hour || (w.hour === '24' && want.hour === '00')) && w.minute === want.minute && (!wd || w.weekday.toLowerCase() === wd.toLowerCase())) return t;
  }
  return null;
}
