import { expect, test } from 'bun:test';
import { projectScope } from '../src/app';

const stored = (...roots: string[]) => ({
  value: {},
  projects: Object.fromEntries(roots.map((root) => [root, {}])),
});

test('one project is found under each spelling of its root', () => {
  expect(projectScope('c:/repo//', stored('C:\\Repo'))).toBe('C:\\Repo');
  expect(projectScope('/home/me/repo//', stored('/home/me/repo'))).toBe('/home/me/repo');
  expect(projectScope('/home/me/Repo', stored('/home/me/repo'))).toBe('/home/me/Repo');
  expect(projectScope('/new/', stored('/home/me/repo'))).toBe('/new/');
});

test('a path with a very long run of slashes does not take long', () => {
  const path = `/${'/'.repeat(200_000)}x`;
  const start = performance.now();
  expect(projectScope(path, stored('/home/me/repo'))).toBe(path);
  expect(performance.now() - start).toBeLessThan(1_000);
});
