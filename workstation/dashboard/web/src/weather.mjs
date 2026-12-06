// What falls down the screen today, if anything: a holiday's emoji, or snow
// when the board has gone cold. Pure, so a date and the rows decide it.

// Easter Sunday, by the anonymous Gregorian computus. Month is 0-based.
export function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  return new Date(year, month, ((h + l - 7 * m + 114) % 31) + 1);
}

// The nth weekday (0 = Sunday) of a month.
const nth = (year, month, weekday, n) => {
  const first = new Date(year, month, 1).getDay();
  return new Date(year, month, 1 + ((weekday - first + 7) % 7) + 7 * (n - 1));
};

const DAY = 864e5;
const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
// From `before` days ahead of the date through the date itself.
const near = (today, date, before = 0) => day(today) >= day(date) - before * DAY && day(today) <= day(date);

/** @type {{ key: string, label: string, emoji: string[], on: (d: Date) => boolean }[]} */
export const HOLIDAYS = [
  { key: 'newyear', label: 'Happy New Year', emoji: ['🎉', '🎊', '🥂', '✨'],
    on: (d) => (d.getMonth() === 11 && d.getDate() === 31) || (d.getMonth() === 0 && d.getDate() === 1) },
  { key: 'valentine', label: "Valentine's Day", emoji: ['❤️', '💘', '💕', '🌹'], on: (d) => near(d, new Date(d.getFullYear(), 1, 14)) },
  { key: 'pi', label: 'Pi Day', emoji: ['🥧', 'π', '🥧', '3.14'], on: (d) => near(d, new Date(d.getFullYear(), 2, 14)) },
  { key: 'stpatrick', label: "St Patrick's Day", emoji: ['☘️', '🍀', '🌈', '🪙'], on: (d) => near(d, new Date(d.getFullYear(), 2, 17)) },
  { key: 'aprilfools', label: "April Fools'", emoji: ['🃏', '🐟', '🤡', '🙃'], on: (d) => near(d, new Date(d.getFullYear(), 3, 1)) },
  // Literally eggs: Holy Week through Easter Sunday.
  { key: 'easter', label: 'Easter', emoji: ['🥚', '🐣', '🐰', '🌷', '🥚'], on: (d) => near(d, easter(d.getFullYear()), 6) },
  { key: 'july4', label: 'Independence Day', emoji: ['🎆', '🎇', '🇺🇸', '✨'], on: (d) => near(d, new Date(d.getFullYear(), 6, 4)) },
  { key: 'halloween', label: 'Halloween', emoji: ['🎃', '👻', '🦇', '🕷️', '🍬'], on: (d) => near(d, new Date(d.getFullYear(), 9, 31), 6) },
  // Thanksgiving, the fourth Thursday of November, and the weekend after.
  { key: 'thanksgiving', label: 'Thanksgiving', emoji: ['🦃', '🥧', '🍂', '🌽', '🍁'],
    on: (d) => { const t = nth(d.getFullYear(), 10, 4, 4); return near(d, new Date(t.getTime() + 3 * DAY), 3); } },
  { key: 'christmas', label: 'Christmas', emoji: ['🎄', '🎁', '⭐', '❄️', '🔔'], on: (d) => near(d, new Date(d.getFullYear(), 11, 25), 7) },
];

export const COLD = { key: 'cold', label: 'the board has gone cold', emoji: ['❄️', '❄️', '❅', '❆', '🥶'] };

// Cold means at least 80% of the sessions that have had a reply, and at least
// three of them: one stale session out of one is not weather.
export const COLD_SHARE = 0.8;
export const COLD_MIN = 3;
export function coldShare(rows) {
  const replied = (rows || []).filter((r) => r.cache?.expiresAt != null);
  if (replied.length < COLD_MIN) return 0;
  return replied.filter((r) => r.cache.cold).length / replied.length;
}

// A holiday wins over the cold: snow on Christmas is the holiday's own.
// `force` is a theme key from ?weather=, for a look on any day.
export function weatherFor(date, rows, force) {
  if (force) return [...HOLIDAYS, COLD].find((t) => t.key === force) || null;
  return HOLIDAYS.find((h) => h.on(date)) || (coldShare(rows) >= COLD_SHARE ? COLD : null);
}
