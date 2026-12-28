import './setup-dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { TimeRuler } from '../src/primitives';
import { layOutRuler, wallClock, zoomBetween } from '../src/primitives/display/time-ruler-scale';

const { lang } = document.documentElement;
beforeAll(() => {
  document.documentElement.lang = 'en';
});
afterAll(() => {
  document.documentElement.lang = lang;
});
afterEach(cleanup);

const HOUR = 3_600_000;
const NOW = new Date(2026, 11, 28, 17, 0);
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour);
const texts = (times: Date[], kind?: string) =>
  layOutRuler(times, NOW, 440)
    .labels.filter((label) => !kind || label.kind === kind)
    .map((label) => label.text);

describe('TimeRuler', () => {
  test('pins sit at their true places, so a weekend shows as a gap', () => {
    const [thursday = 0, friday = 0, monday = 0] = layOutRuler(
      [at(31), at(32), at(35)],
      NOW,
      440,
    ).pins;
    expect((monday - friday) / (friday - thursday)).toBeCloseTo(3);
    expect(monday).toBeLessThan(1);
  });

  test('the marks fit the distance, from minutes to years', () => {
    expect(texts([0.5, 1, 1.5].map((h) => new Date(NOW.getTime() + h * HOUR)))).toEqual([
      '17:30',
      '18:00',
      '18:30',
    ]);
    expect(texts([at(29), at(30), at(31)])).toEqual(['Tue 29', 'Wed 30', 'Thu 31']);
    expect(texts([new Date(2027, 3, 10)])).toContain('Feb');
    for (const hours of [0.05, 1, 5, 40, 200, 700, 3000, 9000, 90_000, 900_000]) {
      const { marks } = layOutRuler([new Date(NOW.getTime() + hours * HOUR)], NOW, 440);
      expect(marks.length).toBeGreaterThan(1);
      expect(marks.length).toBeLessThan(120);
    }
  });

  test('labels never touch', () => {
    for (let hours = 1; hours < 9000; hours = Math.ceil(hours * 1.3)) {
      const labels = layOutRuler([new Date(NOW.getTime() + hours * HOUR)], NOW, 300).labels;
      const centers = labels.map((label) => label.at * 300).toSorted((a, b) => a - b);
      centers.slice(1).forEach((center, index) => {
        expect(center - (centers[index] ?? 0)).toBeGreaterThan(20);
      });
    }
  });

  test('a zoom takes even steps in scale and ends on the exact time', () => {
    const steps = [0, 0.5, 1].map((progress) => zoomBetween(HOUR, 100 * HOUR, progress) / HOUR);
    expect(steps[0]).toBeCloseTo(1);
    expect(steps[1]).toBeCloseTo(10);
    expect(steps[2]).toBe(100);
  });

  test('reads the clock of the given zone', () => {
    const noon = Date.UTC(2026, 11, 28, 12);
    expect(wallClock(noon, 'Asia/Tokyo').getHours()).toBe(21);
    expect(wallClock(noon, 'Asia/Kolkata').getMinutes()).toBe(30);
  });

  test('names the first time and lists the others for screen readers', () => {
    const view = render(() => (
      <TimeRuler now={NOW.getTime()} times={[at(29), at(31)].map((date) => date.getTime())} />
    ));
    expect(view.getByText('Tomorrow, 09:00')).toBeTruthy();
    expect(view.getByText('in 16 hours')).toBeTruthy();
    expect(view.getByRole('listitem').textContent).toBe('Thu, Dec 31, 09:00');
  });

  test('says why there is no time', () => {
    const view = render(() => <TimeRuler now={NOW.getTime()} times={[]} problem="Choose a day." />);
    expect(view.getByRole('alert').textContent).toBe('Choose a day.');
    expect(view.container.querySelectorAll('.ura-ruler-pin, .is-lit')).toHaveLength(0);
  });
});
