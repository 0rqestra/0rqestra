// When a usage limit resets, read from the tool's own words. Claude Code and Codex normally also report the time as a
// number, but not always with the refusal itself; then their message is the only place it stands:
//   Claude Code: "resets 3pm (Europe/Stockholm)", "resets Oct 12, 10am (…)", older "…limit reached|1760000000"
//   Codex: "try again at 3:45 PM", "try again at Oct 12th, 2026 3:45 PM", "try again in 3 days 4 hours"
// Anything else gives null: no time is better than a wrong one.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY = 86_400_000;
// The longest usage window is a month; a time further away was misread.
const MAX_AHEAD = 32 * DAY;
// A clock time is told without its seconds, so a refusal can name a minute that has just begun. That is now, not the same
// time tomorrow: the tool may be asked again in a minute.
const JUST_PASSED = 2 * 60_000;
const upcoming = (at: number, now: number): number => (at <= now && now - at < JUST_PASSED ? now + 60_000 : at);

const WHEN = /(?:resets|try again)(?: at| on)? (?:([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?(?:, (\d{4}))?(?:,| at)* )?(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\b(?:\.? ?\(([A-Za-z_+\-/0-9]+)\))?/i;
const DURATION = /(?:resets|try again) in ((?:\d+ ?(?:days?|hours?|minutes?|[dhm])\b[ ,]*(?:and )?)+)/i;

// The wall clock in a zone at a moment, as if it were UTC.
function wall(ms: number, zone?: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    ...(zone ? { timeZone: zone } : {}), hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
  }).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
}

// The moment a wall clock shows `clock` in a zone. Twice, because the offset can differ between the guess and the answer.
function moment(clock: number, zone?: string): number {
  let ms = clock;
  for (let i = 0; i < 2; i++) ms += clock - wall(ms, zone);
  return ms;
}

function read(message: string, now: number): number | null {
  const epoch = /\|(\d{10})\b/.exec(message);
  if (epoch) return Number(epoch[1]) * 1000;
  const text = message.replace(/\s+/g, " ");
  const duration = DURATION.exec(text);
  if (duration) {
    let ms = 0;
    for (const [, n, unit] of duration[1]!.matchAll(/(\d+) ?([dhm])/gi)) ms += Number(n) * { d: DAY, h: 3_600_000, m: 60_000 }[unit!.toLowerCase() as "d" | "h" | "m"];
    return now + ms;
  }
  const m = WHEN.exec(text);
  if (!m) return null;
  const [, monthName, dayText, yearText, hourText, minuteText, half, zone] = m;
  const hour = Number(hourText), minute = Number(minuteText ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const time = ((hour % 12) + (half!.toLowerCase() === "p" ? 12 : 0)) * 3_600_000 + minute * 60_000;
  const today = new Date(wall(now, zone));
  if (!monthName) {
    const day = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const at = upcoming(moment(day + time, zone), now);
    return at > now ? at : moment(day + DAY + time, zone);
  }
  const month = MONTHS.indexOf(monthName.toLowerCase());
  if (month < 0) return null;
  const on = (year: number) => {
    const day = Date.UTC(year, month, Number(dayText));
    return new Date(day).getUTCMonth() === month ? upcoming(moment(day + time, zone), now) : null;
  };
  if (yearText) return on(Number(yearText));
  const at = on(today.getUTCFullYear());
  return at !== null && at <= now ? on(today.getUTCFullYear() + 1) : at;
}

// Seconds since the epoch, or null.
export function resetFromText(message: string, now: number = Date.now()): number | null {
  try {
    const at = read(message, now);
    return at !== null && at > now && at - now <= MAX_AHEAD ? Math.round(at / 1000) : null;
  } catch {
    return null; // A zone this computer does not know.
  }
}
