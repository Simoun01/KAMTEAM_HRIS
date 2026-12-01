/**
 * Working hours and overtime, from a clock-in and a clock-out.
 *
 * The rule: a day is eight paid hours. Anything beyond the eighth hour is
 * overtime, counted separately, because payroll pays the two at different
 * rates — so the eight and the overtime must never overlap or an hour would
 * be paid twice.
 *
 * This is the screen's copy, so the boxes fill in as the times are typed.
 * The database enforces the same rule in app.attendance_hours() and has the
 * last word: these figures are never taken on trust from a browser.
 */

export const PAID_HOURS_PER_DAY = 8;

/** 'HH:MM' to minutes past midnight, or null if it is not a time. */
export function minutesOfDay(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Splits a shift into paid hours and overtime.
 *
 * A clock-out earlier than the clock-in is a shift that crossed midnight,
 * not a mistake, so it runs on into the next day. Returns null when there is
 * nothing to work from, which leaves whatever was already recorded alone —
 * a day entered without times is a judgement someone made, not a gap to
 * overwrite with zeroes.
 */
export function splitHours(clockIn, clockOut, status) {
  // A day nobody worked is zero, whatever the clock says.
  if (status === 'Absent') return { total_hours: 0, overtime_hours: 0 };

  const start = minutesOfDay(clockIn);
  const end = minutesOfDay(clockOut);
  if (start === null || end === null) return null;

  const minutes = end >= start ? end - start : end + 24 * 60 - start;
  const worked = Math.min(minutes / 60, 24);
  const paid = Math.min(worked, PAID_HOURS_PER_DAY);

  return {
    total_hours: Number(paid.toFixed(2)),
    overtime_hours: Number(Math.max(worked - PAID_HOURS_PER_DAY, 0).toFixed(2))
  };
}

/** What the read-only boxes say when there is nothing to compute from yet. */
export function hoursHint(clockIn, clockOut, status) {
  if (status === 'Absent') return 'Absent: no hours are counted.';
  const split = splitHours(clockIn, clockOut, status);
  if (!split) return 'Fill in both times and these are worked out for you.';
  if (split.overtime_hours > 0) {
    return `${split.total_hours} paid hours, then ${split.overtime_hours} over the eighth hour as overtime.`;
  }
  return `${split.total_hours} hours worked, within the ${PAID_HOURS_PER_DAY}-hour day.`;
}
