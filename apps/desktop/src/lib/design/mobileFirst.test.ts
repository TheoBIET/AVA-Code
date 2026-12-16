import { expect, test } from 'vitest';

import { writtenMobileFirst } from './mobileFirst';

const many = (token: string, n: number) => Array.from({ length: n }, () => token);

test('a page that says its larger sizes apart is mobile first', () => {
  expect(writtenMobileFirst([...many('md:p-8', 4), 'lg:grid-cols-3', 'p-4'])).toBe(true);
  expect(writtenMobileFirst([...many('md:p-8', 6), ...many('max-md:p-2', 4)])).toBe(false);
  expect(writtenMobileFirst(['md:p-8', 'p-4'])).toBe(false);
  expect(writtenMobileFirst(many('data-[open]:md:p-8', 6))).toBe(false);
  expect(writtenMobileFirst(many('[&:md]:p-8', 6))).toBe(false);
});
