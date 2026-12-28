const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Unit = 'minute' | 'hour' | 'day' | 'month';

interface Scale {
  /** The furthest time from now this scale still shows well. */
  readonly reach: number;
  /** A mark every `every` units. */
  readonly unit: Unit;
  readonly every: number;
  readonly isMajor: (at: Date) => boolean;
  readonly axisText: (at: Date) => string;
  readonly pinText: (at: Date) => string;
  /** Major marks are days, so a pin's own day needs no second label. */
  readonly byDay?: boolean;
}

const language = (): string | undefined => document.documentElement.lang || undefined;
const textOf = (at: Date, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(language(), options).format(at);
const clock = (at: Date): string =>
  textOf(at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekday = (at: Date): string => textOf(at, { weekday: 'short' });
const monthDay = (at: Date): string => textOf(at, { month: 'short', day: 'numeric' });
const month = (at: Date): string => textOf(at, { month: 'short' });
const year = (at: Date): string => String(at.getFullYear());

const onTheHour = (at: Date): boolean => at.getMinutes() === 0;
const everyMinutes = (count: number) => (at: Date) => at.getMinutes() % count === 0;

/** From near to far; the first whose `reach` covers the last time is used. */
const SCALES: readonly Scale[] = [
  {
    reach: 40 * MINUTE,
    unit: 'minute',
    every: 1,
    isMajor: everyMinutes(5),
    axisText: clock,
    pinText: clock,
  },
  {
    reach: 2.5 * HOUR,
    unit: 'minute',
    every: 5,
    isMajor: everyMinutes(30),
    axisText: clock,
    pinText: clock,
  },
  {
    reach: 7 * HOUR,
    unit: 'minute',
    every: 15,
    isMajor: onTheHour,
    axisText: clock,
    pinText: clock,
  },
  {
    reach: 44 * HOUR,
    unit: 'hour',
    every: 1,
    isMajor: (at) => at.getHours() % 6 === 0,
    axisText: (at) => (at.getHours() === 0 ? weekday(at) : clock(at)),
    pinText: clock,
  },
  {
    reach: 9 * DAY,
    unit: 'hour',
    every: 6,
    isMajor: (at) => at.getHours() === 0,
    axisText: weekday,
    pinText: (at) => `${weekday(at)} ${at.getDate()}`,
    byDay: true,
  },
  {
    reach: 33 * DAY,
    unit: 'day',
    every: 1,
    isMajor: (at) => at.getDay() === 1,
    axisText: monthDay,
    pinText: monthDay,
    byDay: true,
  },
  {
    reach: 130 * DAY,
    unit: 'day',
    every: 7,
    isMajor: (at) => at.getDate() <= 7,
    axisText: month,
    pinText: monthDay,
  },
  {
    reach: 800 * DAY,
    unit: 'month',
    every: 1,
    isMajor: (at) => at.getMonth() % 3 === 0,
    axisText: (at) => (at.getMonth() === 0 ? year(at) : month(at)),
    pinText: monthDay,
  },
  {
    reach: Number.POSITIVE_INFINITY,
    unit: 'month',
    every: 12,
    isMajor: () => true,
    axisText: year,
    pinText: (at) => textOf(at, { month: 'short', year: 'numeric' }),
  },
];

function floorTo(at: Date, unit: Unit, every: number): Date {
  const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()];
  switch (unit) {
    case 'minute':
      return new Date(Math.floor(at.getTime() / (every * MINUTE)) * every * MINUTE);
    case 'hour':
      return new Date(y, m, d, Math.floor(at.getHours() / every) * every);
    case 'day':
      return new Date(y, m, d);
    case 'month':
      return new Date(y, Math.floor(m / every) * every, 1);
  }
}

function after(at: Date, unit: Unit, count: number): Date {
  const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()];
  switch (unit) {
    case 'minute':
      return new Date(at.getTime() + count * MINUTE);
    case 'hour':
      return new Date(y, m, d, at.getHours() + count);
    case 'day':
      return new Date(y, m, d + count);
    case 'month':
      return new Date(y, m + count, 1);
  }
}

/** The clock and calendar of `timeZone` at a moment, as a date to read in local fields. */
export function wallClock(at: number, timeZone?: string): Date {
  if (!timeZone || timeZone === new Intl.DateTimeFormat().resolvedOptions().timeZone) {
    return new Date(at);
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    }).formatToParts(at);
    const read = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    return new Date(
      read('year'),
      read('month') - 1,
      read('day'),
      read('hour'),
      read('minute'),
      read('second'),
    );
  } catch {
    return new Date(at);
  }
}

/** "Tomorrow, 09:00". */
export function momentTitle(
  at: Date,
  now: Date,
  words: { readonly today: string; readonly tomorrow: string },
): string {
  const day = floorTo(at, 'day', 1).getTime();
  const today = floorTo(now, 'day', 1);
  const name =
    day === today.getTime()
      ? words.today
      : day === after(today, 'day', 1).getTime()
        ? words.tomorrow
        : textOf(at, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${name}, ${clock(at)}`;
}

/** "in 16 hours". */
export function distanceText(ms: number): string {
  const formatter = new Intl.RelativeTimeFormat(language());
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 60) return formatter.format(minutes, 'minute');
  const hours = Math.round(ms / HOUR);
  if (hours < 48) return formatter.format(hours, 'hour');
  const days = Math.round(ms / DAY);
  if (days < 60) return formatter.format(days, 'day');
  return formatter.format(Math.max(1, Math.round(ms / (30.44 * DAY))), 'month');
}

export interface RulerMark {
  /** Place on the ruler, 0 to 1. */
  readonly at: number;
  readonly major: boolean;
  /** Before the first time. */
  readonly lit: boolean;
}

export interface RulerLabel {
  readonly at: number;
  readonly text: string;
  readonly kind: 'axis' | 'next' | 'later';
  /** Too close to the end to be centered. */
  readonly atEnd: boolean;
}

export interface RulerLayout {
  readonly pins: readonly number[];
  readonly marks: readonly RulerMark[];
  readonly labels: readonly RulerLabel[];
}

/** Closer than this many pixels to a pin, a mark is left out. */
const MARK_GAP = 8;
const LABEL_GAP = 8;
/** What "now" takes at the start. */
const NOW_WIDTH = 28;
const EMPTY_SPAN = DAY;
const MAX_MARKS = 400;

/** About how wide 10.5px text is. Han, kana and hangul are about twice as wide as Latin. */
const widthOf = (text: string): number =>
  Array.from(text).reduce((sum, char) => sum + ((char.codePointAt(0) ?? 0) > 0x2e80 ? 11 : 6), 4);

/** How far from now the ruler has to show, in ms. */
export function reachOf(times: readonly Date[], now: Date): number {
  const last = times.at(-1);
  return last ? Math.max(MINUTE, last.getTime() - now.getTime()) : EMPTY_SPAN / 1.1;
}

/** A place between two distances, `progress` 0 to 1. Even steps look like an even zoom, from minutes to years. */
export function zoomBetween(from: number, to: number, progress: number): number {
  const start = Math.log(Math.max(MINUTE, from));
  return progress >= 1 ? to : Math.exp(start + (Math.log(Math.max(MINUTE, to)) - start) * progress);
}

/**
 * Places the marks, pins and labels of a ruler `width` pixels wide that starts now and reaches just past the last
 * time, or past `reach` while it zooms. Pins' labels go first; one that would touch another is left out.
 */
export function layOutRuler(
  times: readonly Date[],
  now: Date,
  width: number,
  reach = reachOf(times, now),
): RulerLayout {
  const span = reach * 1.1;
  const scale = SCALES.find((entry) => reach <= entry.reach) ?? (SCALES.at(-1) as Scale);
  const place = (at: Date): number => (at.getTime() - now.getTime()) / span;
  const pins = times.map(place);

  const labels: RulerLabel[] = [];
  const taken: [number, number][] = [[-LABEL_GAP, NOW_WIDTH]];
  const label = (at: Date, text: string, kind: RulerLabel['kind']): void => {
    const x = place(at) * width;
    const size = widthOf(text);
    const atEnd = x + size / 2 > width + LABEL_GAP;
    const start = atEnd ? x - size + LABEL_GAP : x - size / 2;
    if (taken.some(([from, to]) => start < to + LABEL_GAP && start + size > from - LABEL_GAP)) {
      return;
    }
    taken.push([start, start + size]);
    labels.push({ at: place(at), text, kind, atEnd });
  };
  times.forEach((at, index) => {
    label(at, scale.pinText(at), index === 0 ? 'next' : 'later');
  });

  const pinDays = new Set(times.map((at) => floorTo(at, 'day', 1).getTime()));
  const marks: RulerMark[] = [];
  let at = floorTo(now, scale.unit, scale.every);
  for (let count = 0; count < MAX_MARKS; count += 1) {
    at = after(at, scale.unit, scale.every);
    const position = place(at);
    if (position > 1) break;
    const x = position * width;
    const major = scale.isMajor(at);
    if (x > MARK_GAP && pins.every((pin) => Math.abs(pin * width - x) >= MARK_GAP)) {
      marks.push({ at: position, major, lit: pins[0] !== undefined && position < pins[0] });
    }
    if (major && !(scale.byDay && pinDays.has(floorTo(at, 'day', 1).getTime()))) {
      label(at, scale.axisText(at), 'axis');
    }
  }
  return { pins, marks, labels };
}
