import { describe, expect, it } from 'vitest';

import { betweenTags, declarationAt, regionAt } from './codeContext';

describe('regionAt', () => {
  it('finds the language of a part of a mixed file', () => {
    const vue = '<script setup lang="ts">\nconst a = 1;\n</script>\n<template><p>';
    expect(regionAt(vue, 'vue')?.language).toBe('vue');
    expect(regionAt('<script setup lang="ts">\nconst a', 'vue')?.language).toBe('typescript');
    expect(regionAt(`${vue}</p></template>\n<style lang="scss" scoped>\n.a {`, 'vue')?.language).toBe('scss');
    expect(regionAt('<style>\na {', 'html')?.language).toBe('css');
    expect(regionAt('<!-- <style> ', 'html')).toBeNull();
    expect(regionAt('<p><?php echo ', 'php')?.language).toBe('php');
    expect(regionAt('<p><?= $a ?> <b>', 'php')?.language).toBe('html');
    expect(regionAt('anything <script>', 'rust')).toEqual({ language: 'rust', start: 0 });
  });
});

describe('betweenTags', () => {
  it('is false in a tag and in a template expression', () => {
    expect(betweenTags('<div>\n  ', 'html')).toBe(true);
    expect(betweenTags('a < b ', 'html')).toBe(true);
    expect(betweenTags('<div class="a" ', 'html')).toBe(false);
    expect(betweenTags('<div class="a > b', 'html')).toBe(false);
    expect(betweenTags('<b @click="() => go()">', 'vue')).toBe(true);
    expect(betweenTags('<b @click="() => ', 'vue')).toBe(false);
    expect(betweenTags('<p>{{ a.', 'vue')).toBe(false);
    expect(betweenTags('<p>{{ a }} ', 'vue')).toBe(true);
    expect(betweenTags('<p>{a.', 'svelte')).toBe(false);
    expect(betweenTags('<button on:click={() => go()}>', 'svelte')).toBe(true);
  });
});

describe('declarationAt', () => {
  const typed = (text: string, lines = false) => {
    const start = declarationAt(text, lines);
    return start === null ? null : text.slice(start);
  };
  it('finds a declaration being typed, and nothing else', () => {
    expect(typed('.a { m10')).toBe('m10');
    expect(typed('.a {\n  color: red;\n  df')).toBe('df');
    expect(typed('.a { /* b */ m10')).toBe('m10');
    expect(typed('.a { b: url(data:image/png;base64,x); m1')).toBe('m1');
    expect(typed('m10')).toBeNull();
    expect(typed('.a { color: re')).toBeNull();
    expect(typed('.a { } p')).toBeNull();
    expect(typed('.a { content: "m1')).toBeNull();
    expect(typed('.a { /* m1')).toBeNull();
  });
  it('knows at-rules, nesting and SCSS', () => {
    expect(typed('@media (min-width: 1px) { p')).toBeNull();
    expect(typed('@media print { .a { p')).toBe('p');
    expect(typed('.a { @media print { p')).toBe('p');
    expect(typed('@font-face { ff')).toBe('ff');
    expect(typed('.a { .b-#{$c} { m1')).toBe('m1');
    expect(typed('.a { width: #{$c', true)).toBeNull();
    expect(typed('.a { // m1', true)).toBeNull();
    expect(typed('.a { // x\n m1', true)).toBe('m1');
  });
});
