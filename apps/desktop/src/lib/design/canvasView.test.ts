import { describe, expect, test } from 'vitest';

import {
  canvasColor,
  canvasInk,
  clickFrame,
  drawFrame,
  frameBadge,
  frameSize,
  isHexColor,
  leftMessage,
  pageBounds,
  sectionAt,
  sectionChange,
  serverLabel,
  stepZoom,
  thumbPath,
  zoomLabel,
} from './canvasView';
import type { Frame, Page, ServerStatus } from './types';

const frame = (over: Partial<Frame> = {}): Frame => ({
  id: 'f1',
  name: 'Checkout',
  url: '/checkout',
  x: 0,
  y: 0,
  width: 1440,
  height: 900,
  z: 0,
  ...over,
});

const page = (over: Partial<Page> = {}): Page => ({
  id: 'p1',
  name: 'Page 1',
  sections: [],
  frames: [],
  images: [],
  ...over,
});

const server = (over: Partial<ServerStatus> = {}): ServerStatus => ({
  state: 'running',
  folder: '/repo',
  command: 'pnpm dev',
  upstream: 'http://localhost:3000',
  proxy: 'http://127.0.0.1:4100',
  terminal: 3,
  log: [],
  error: null,
  exitCode: null,
  ...over,
});

describe('the canvas background', () => {
  test('auto is the window, the greys are fixed, a custom colour is itself', () => {
    expect(canvasColor('auto')).toBe('var(--color-window)');
    expect(canvasColor('light')).toBe('#e7e7ea');
    expect(canvasColor('dark')).toBe('#26272b');
    expect(canvasColor('#123abc')).toBe('#123abc');
  });

  test('only #rrggbb is a custom colour', () => {
    expect(isHexColor('#a1b2c3')).toBe(true);
    expect(isHexColor('#abc')).toBe(false);
    expect(isHexColor('red')).toBe(false);
    expect(isHexColor('#12345g')).toBe(false);
  });

  test('labels on the canvas read on its colour, not on the theme', () => {
    expect(canvasInk('auto').text).toBe('var(--color-foreground)');
    // A light grey takes dark ink, a dark grey light ink, whatever the theme.
    expect(canvasInk('light').text).toBe(canvasInk('#ffffff').text);
    expect(canvasInk('dark').text).toBe(canvasInk('#000000').text);
    expect(canvasInk('light').text).not.toBe(canvasInk('dark').text);
    expect(canvasInk('#fafafa').scheme).toBe('light');
    expect(canvasInk('#1a1a40').scheme).toBe('dark');
  });
});

describe('a frame’s title row', () => {
  test('a variant says it never reaches main; anything else is a live route', () => {
    expect(frameBadge(frame({ variant: 'B' }))).toBe('Variant B · not for main');
    expect(frameBadge(frame())).toBe('Live route');
  });

  test('the size names its preset when it is one', () => {
    expect(frameSize(frame())).toBe('Desktop · 1440 × 900');
    expect(frameSize(frame({ width: 390, height: 844 }))).toBe('Phone · 390 × 844');
    expect(frameSize(frame({ width: 1000.4, height: 700 }))).toBe('1000 × 700');
  });

  test('a frame that left the app says where it went and where it was', () => {
    expect(leftMessage('evil.example')).toBe('This frame left the app (evil.example)');
    expect(leftMessage(null)).toBe('This frame left the app (another site)');
  });

  test('a thumbnail lives where Rust keeps it, the id made safe', () => {
    expect(thumbPath('checkout-b-phone')).toBe('.ava/design/captures/thumb-checkout-b-phone.png');
    expect(thumbPath('a b/c')).toBe('.ava/design/captures/thumb-a-b-c.png');
    expect(thumbPath('///')).toBe('.ava/design/captures/thumb-frame.png');
  });
});

describe('zoom', () => {
  test('steps in and out through round values, within 5–800 %', () => {
    expect(stepZoom(1, 'in')).toBe(1.5);
    expect(stepZoom(1, 'out')).toBe(0.75);
    expect(stepZoom(0.3, 'in')).toBe(0.5);
    expect(stepZoom(0.3, 'out')).toBe(0.25);
    expect(stepZoom(8, 'in')).toBe(8);
    expect(stepZoom(0.05, 'out')).toBe(0.05);
  });

  test('the label is a whole percentage', () => {
    expect(zoomLabel(1)).toBe('100%');
    expect(zoomLabel(0.1667)).toBe('17%');
  });
});

describe('the page', () => {
  const sections = [
    { id: 's1', name: 'A', x: 0, y: 0, width: 1000, height: 1000 },
    { id: 's2', name: 'B', x: 500, y: 500, width: 1000, height: 1000 },
    { id: 'h', name: 'Hidden', x: -5000, y: -5000, width: 10, height: 10, hidden: true },
  ];

  test('bounds hold every visible section, frame and image', () => {
    const p = page({ sections, frames: [frame({ x: 2000, y: 100, width: 390, height: 844 })] });
    expect(pageBounds(p)).toEqual({ x: 0, y: 0, width: 2390, height: 1500 });
    expect(pageBounds(page())).toBeNull();
  });

  test('the section under a point is the top-most visible one', () => {
    const p = page({ sections });
    expect(sectionAt(p, { x: 600, y: 600 })?.id).toBe('s2');
    expect(sectionAt(p, { x: 100, y: 100 })?.id).toBe('s1');
    expect(sectionAt(p, { x: -4995, y: -4995 })).toBeNull();
  });

  test('a click with the frame tool places the toolbar’s preset, in the section under it', () => {
    const p = page({ sections });
    expect(clickFrame(p, 'phone', { x: 100.6, y: 200.2 })).toEqual({
      page: 'p1',
      url: '/',
      name: 'Phone',
      preset: 'phone',
      x: 101,
      y: 200,
      section: 's1',
    });
    expect(clickFrame(page(), 'desktop', { x: 0, y: 0 }).section).toBeUndefined();
  });

  test('a drawn frame is free-size, alone, and kept within 200–4096', () => {
    expect(drawFrame(page(), { x: 10, y: 20, width: 50, height: 9000 })).toEqual({
      page: 'p1',
      url: '/',
      name: 'Frame',
      width: 200,
      height: 4096,
      twin: 'none',
      x: 10,
      y: 20,
    });
  });

  test('a drawn section is named after the count; a click makes one of a default size', () => {
    const p = page({ sections });
    expect(sectionChange(p, { x: 0, y: 0, width: 600, height: 400 }, 'new')).toEqual({
      op: 'addSection',
      page: 'p1',
      section: { id: 'new', name: 'Section 4', x: 0, y: 0, width: 600, height: 400 },
    });
    const click = sectionChange(p, { x: 5, y: 5, width: 2, height: 1 }, 'n2');
    expect(click.op === 'addSection' && click.section.width).toBe(1200);
  });
});

describe('the server bar', () => {
  test('says what the server is doing, with a tone', () => {
    expect(serverLabel(server())).toEqual({ text: 'Running', tone: 'success' });
    expect(serverLabel(server({ state: 'starting' }))).toEqual({ text: 'Starting…', tone: 'warning' });
    expect(serverLabel(server({ state: 'stopped' }))).toEqual({ text: 'Stopped', tone: 'faint' });
    expect(serverLabel(server({ state: 'exited', exitCode: 1 }))).toEqual({
      text: 'Exited with code 1',
      tone: 'danger',
    });
    expect(serverLabel(server({ state: 'exited', error: 'No answer after 3 minutes.' })).text).toBe(
      'No answer after 3 minutes.',
    );
    expect(serverLabel(null)).toEqual({ text: 'No dev server', tone: 'faint' });
  });
});
