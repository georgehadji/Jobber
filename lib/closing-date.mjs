// @ts-check
// lib/closing-date.mjs — one reading of "the day applications close", as 'YYYY-MM-DD'.
//
// The day is kept as the source states it and never converted between time
// zones. Because of that a posting only counts as past once a full extra day
// has gone by: midnight here can still be the closing day somewhere else.

const GRACE_DAYS = 1;

/**
 * The calendar day at the start of an ISO-like string, or of a Date (YAML turns an unquoted date into one).
 * @param {unknown} value
 * @returns {string} 'YYYY-MM-DD', or '' when the value holds no real date.
 */
export function closingDay(value) {
  const iso = value instanceof Date ? (Number.isNaN(value.getTime()) ? '' : value.toISOString()) : value;
  const day = typeof iso === 'string' ? /^\s*(\d{4}-\d{2}-\d{2})(?!\d)/.exec(iso)?.[1] : undefined;
  if (!day) return '';
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(day) ? day : ''; // rejects 31 February
}

/** Today in the user's own time zone. */
export function localToday(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * Whole days from `today` until `day`; negative once it is behind us.
 * @param {string} day
 * @param {string} today
 */
export function daysLeft(day, today) {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/**
 * @param {string} day '' (unknown) is never past.
 * @param {string} today
 */
export function isPast(day, today) {
  return day !== '' && daysLeft(day, today) < -GRACE_DAYS;
}
