// Runs the browser's element picker (src/lib/annotator.js, given as the argument) on a small hand-made document and
// checks the selectors it builds and the component it finds. Run by `cargo test` (annotate.rs) when Node is there.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

const all = [];

function element(tag, { id = '', classes = [], attrs = {} } = {}, children = []) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    classList: classes,
    parentElement: null,
    children,
    getAttribute: (name) => (name === 'id' ? id || null : (attrs[name] ?? null)),
    get previousElementSibling() {
      const siblings = this.parentElement?.children ?? [];
      return siblings[siblings.indexOf(this) - 1] ?? null;
    },
    get nextElementSibling() {
      const siblings = this.parentElement?.children ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    },
  };
  for (const child of children) child.parentElement = el;
  all.push(el);
  return el;
}

// The selectors the picker writes: `tag#id`, `tag[attr="v"]`, `tag.a.b`, `:nth-of-type(n)`, joined by ` > `.
function matchesPart(el, part) {
  const found = /^([a-z0-9]+)(?:#([\w-]+))?(?:\[([\w-]+)="([^"]*)"\])?((?:\.[\w-]+)*)(?::nth-of-type\((\d+)\))?$/.exec(
    part,
  );
  if (!found) throw new Error(`Unexpected selector part ${part}`);
  const [, tag, id, attr, value, classes, nth] = found;
  if (el.tagName.toLowerCase() !== tag) return false;
  if (id && el.id !== id) return false;
  if (attr && el.getAttribute(attr) !== value) return false;
  for (const name of classes.split('.').filter(Boolean)) if (!el.classList.includes(name)) return false;
  if (nth) {
    const same = (el.parentElement?.children ?? [el]).filter((s) => s.tagName === el.tagName);
    if (same.indexOf(el) + 1 !== Number(nth)) return false;
  }
  return true;
}

const document = {
  querySelectorAll(selector) {
    const parts = selector.split(' > ');
    return all.filter((el) => {
      let current = el;
      for (let i = parts.length - 1; i >= 0; i--) {
        if (!current || !matchesPart(current, parts[i])) return false;
        current = current.parentElement;
      }
      return true;
    });
  },
};

const card = (n) =>
  element('article', { classes: ['card'] }, [
    element('h2', {}, []),
    element('button', { classes: ['add', 'primary', 'Button_root__a8F3k'], attrs: { 'aria-label': `Add ${n}` } }),
  ]);
const cards = [card(1), card(2), card(3)];
const buy = element('button', { id: 'buy' });
const generated = element('button', { id: ':r1:', classes: ['css-1q2w3e', 'p-4', 'hover:bg-x'] });
const tested = element('a', { attrs: { 'data-testid': 'checkout' } });
const body = element('body', {}, [
  element('main', {}, [element('section', { classes: ['grid'] }, cards), buy]),
  element('footer', {}, [generated, tested]),
]);
const html = element('html', {}, [body]);
for (const el of all) el.ownerDocument = document;

globalThis.window = globalThis;
globalThis.document = document;
globalThis.location = { href: 'http://localhost:3000/' };
runInThisContext(readFileSync(process.argv[2], 'utf8'));
const { selectorFor, framework } = window.__avaAnnotate;

const button = (n) => cards[n].children[1];
assert.equal(selectorFor(buy), 'button#buy');
assert.equal(selectorFor(button(1)), 'article.card:nth-of-type(2) > button.add.primary');
assert.equal(selectorFor(cards[2]), 'article.card:nth-of-type(3)');
assert.equal(selectorFor(generated), 'footer > button');
assert.equal(selectorFor(tested), 'a[data-testid="checkout"]');
for (const el of all.filter((e) => e !== html && e !== body)) {
  assert.deepEqual(document.querySelectorAll(selectorFor(el)), [el], `${selectorFor(el)} finds one element`);
}

// React: the nearest named component and where it is written, from a dev build's fiber.
const Card = () => null;
button(0).__reactFiber$x = {
  type: 'button',
  _debugStack: {
    stack: [
      'Error: react-stack-top-frame',
      '    at exports.jsxDEV (http://localhost:3000/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)',
      '    at ProductCard (http://localhost:3000/src/components/ProductCard.tsx?t=17:42:7)',
    ].join('\n'),
  },
  return: { type: { name: 'Provider' }, return: { type: Object.assign(Card, { displayName: 'ProductCard' }) } },
};
assert.deepEqual(framework(button(0)), { component: 'ProductCard', source: 'src/components/ProductCard.tsx:42' });
button(2).__reactFiber$y = { type: Card, _debugSource: { fileName: '/app/src/Card.jsx', lineNumber: 7 } };
assert.deepEqual(framework(button(2)), { component: 'ProductCard', source: '/app/src/Card.jsx:7' });

console.log('annotator: selectors and components ok');
