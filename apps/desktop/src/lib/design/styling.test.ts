import { describe, expect, test } from 'vitest';

import {
  classEdit,
  classEdits,
  colorClass,
  hexOf,
  radiusClass,
  scopeName,
  spacingClass,
  splitClass,
  textSizeClass,
  type Theme,
  weightClass,
} from './styling';

const theme: Theme = { spacing: 4, text: {}, radius: { lg: 8 }, colors: { surface: '#19191c' } };
const all = (classes: string) => ({ classes: classes.split(' '), active: classes.split(' ') });

describe('the class that says a value', () => {
  test('a step of the scale, else the value itself', () => {
    expect(spacingClass('p', 16, theme)).toBe('p-4');
    expect(spacingClass('gap', 18, theme)).toBe('gap-4.5');
    expect(spacingClass('px', 17, theme)).toBe('px-[17px]');
    expect(spacingClass('p', 18, { ...theme, spacing: null })).toBe('p-[18px]');
    expect(spacingClass('mt', -16, theme)).toBe('-mt-4');
    expect(spacingClass('mt', -17, theme)).toBe('mt-[-17px]');
    expect(spacingClass('m', 0, theme)).toBe('m-0');
  });

  test('sizes, weights, corners and colours by the theme’s names', () => {
    expect(textSizeClass(14, theme)).toBe('text-sm');
    expect(textSizeClass(17, { ...theme, text: { lg: 17 } })).toBe('text-lg');
    expect(textSizeClass(18, { ...theme, text: { lg: 17 } })).toBe('text-[18px]');
    expect(weightClass(600)).toBe('font-semibold');
    expect(radiusClass(8, theme)).toBe('rounded-lg');
    expect(radiusClass(10, theme)).toBe('rounded-[10px]');
    expect(radiusClass(9999, theme)).toBe('rounded-full');
    expect(colorClass('bg', 'surface')).toBe('bg-surface');
    expect(colorClass('text', '#FF0066')).toBe('text-[#ff0066]');
  });

  test('a class is split from its variants, not inside brackets', () => {
    expect(splitClass('md:hover:bg-[url(a:b)]')).toEqual({
      variants: 'md:hover',
      utility: 'bg-[url(a:b)]',
      important: false,
    });
    expect(splitClass('p-4!')).toEqual({ variants: '', utility: 'p-4', important: true });
  });
});

describe('classEdit', () => {
  test('on a desktop the class that says it gives its place', () => {
    expect(classEdit('p-6', all('flex p-4'), 1440, theme)).toEqual({ remove: ['p-4'], add: ['p-6'], scope: '' });
  });

  test('on a phone what is said everywhere stays for the desktop', () => {
    expect(classEdit('p-2', all('flex p-4'), 390, theme)).toEqual({ remove: [], add: ['max-md:p-2'], scope: 'max-md' });
    const again = { classes: ['p-4', 'max-md:p-2'], active: ['p-4', 'max-md:p-2'] };
    expect(classEdit('p-3', again, 390, theme)).toEqual({
      remove: ['max-md:p-2'],
      add: ['max-md:p-3'],
      scope: 'max-md',
    });
  });

  test('an element that says its desktop apart: each frame changes its own', () => {
    const classes = ['p-4', 'md:p-8'];
    expect(classEdit('p-2', { classes, active: ['p-4'] }, 390, theme)).toEqual({
      remove: ['p-4'],
      add: ['p-2'],
      scope: '',
    });
    expect(classEdit('p-6', { classes, active: classes }, 1440, theme)).toEqual({
      remove: ['md:p-8'],
      add: ['md:p-6'],
      scope: 'md',
    });
    // A side of it, where the whole is said.
    expect(classEdit('px-6', { classes, active: classes }, 1440, theme)).toEqual({
      remove: [],
      add: ['md:px-6'],
      scope: 'md',
    });
  });

  test('in a page written mobile first, a desktop says its own from md up', () => {
    const first = { ...all('flex p-4'), mobileFirst: true };
    expect(classEdit('p-6', first, 1440, theme)).toEqual({ remove: [], add: ['md:p-6'], scope: 'md' });
    expect(classEdit('p-2', first, 390, theme)).toEqual({ remove: [], add: ['max-md:p-2'], scope: 'max-md' });
    const apart = { classes: ['p-4', 'md:p-8'], active: ['p-4', 'md:p-8'], mobileFirst: true };
    expect(classEdit('p-6', apart, 1440, theme)).toEqual({ remove: ['md:p-8'], add: ['md:p-6'], scope: 'md' });
    expect(classEdit('mt-2', all('mt-4'), 1440, theme).remove).toEqual(['mt-4']);
  });

  test('a tablet changes alone; a variant of the project’s own keeps it', () => {
    expect(classEdit('p-2', all('p-4'), 834, theme).add).toEqual(['md:max-lg:p-2']);
    expect(classEdit('top-2', all('top-4 app:top-8'), 390, theme)).toEqual({
      remove: ['app:top-8'],
      add: ['app:top-2'],
      scope: 'app',
    });
  });

  test('a size is not a colour, by the theme’s names', () => {
    const own = { ...theme, text: { body: 15 }, colors: { subtle: '#888' } };
    expect(classEdit('text-sm', all('text-body text-subtle'), 1440, own).remove).toEqual(['text-body']);
    expect(classEdit('text-[#ff0066]', all('text-body text-subtle'), 1440, own).remove).toEqual(['text-subtle']);
  });

  test('what it says already changes nothing; what is important stays so', () => {
    expect(classEdit('p-4', all('p-4'), 1440, theme)).toEqual({ remove: [], add: [], scope: '' });
    expect(classEdit('p-6', all('p-4!'), 1440, theme).add).toEqual(['p-6!']);
  });
});

test('several changes make one', () => {
  expect(classEdits(['flex', 'flex-col', 'gap-2'], all('block gap-4'), 1440, theme)).toEqual({
    remove: ['block', 'gap-4'],
    add: ['flex', 'flex-col', 'gap-2'],
    scope: '',
  });
});

test('a scope in words', () => {
  expect(['', 'max-md', 'md:max-lg', 'lg', 'app'].map(scopeName)).toEqual([
    'every size',
    'phones only',
    'tablets only',
    'lg and wider',
    'app only',
  ]);
});

test('a colour as hex', () => {
  expect(hexOf('rgb(255, 0, 102)')).toBe('#ff0066');
  expect(hexOf('rgba(0, 0, 0, 0)')).toBeNull();
  expect(hexOf('oklch(0.5 0.1 20)')).toBeNull();
});
