// meetava.dev: scroll scenes, the live board demo, the features' clips and the release feed. No framework, no build.

const root = document.documentElement;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 900px)');
if (!still.matches) root.classList.add('motion');

// The header turns to glass once the page runs under it.
const header = document.getElementById('header');
const onScroll = () => header.classList.toggle('scrolled', scrollY > 8);
addEventListener('scroll', onScroll, { passive: true });
onScroll();

// ---- Scroll progress: --p from 0 to 1 on the hero's window (it flattens) and the stack (its layers part) ----

const progressed = [...document.querySelectorAll('[data-progress]')];
const layerItems = [...document.querySelectorAll('.layers li')];
const slabs = [...document.querySelectorAll('.slab')];
let ticking = false;
const clamp = (v) => Math.min(1, Math.max(0, v));
function measure() {
  ticking = false;
  const vh = innerHeight;
  for (const el of progressed) {
    const r = el.getBoundingClientRect();
    let p = 1;
    if (el.dataset.progress === 'hero') p = clamp(1 - (r.top - vh * 0.18) / (vh * 0.55));
    else if (el.dataset.progress === 'stack') p = narrow.matches ? 0.7 : clamp(-r.top / (r.height - vh));
    if (still.matches) p = el.dataset.progress === 'stack' ? 0.7 : 1;
    el.style.setProperty('--p', p.toFixed(3));
    if (el.dataset.progress === 'stack') lightLayer(p);
  }
}
// The layer in focus follows the scroll, from You at the top down to Memory.
function lightLayer(p) {
  const on = narrow.matches || still.matches ? -1 : 5 - Math.min(5, Math.floor(p * 6));
  layerItems.forEach((li) => li.classList.toggle('on', on === -1 || Number(li.dataset.layer) === on));
  slabs.forEach((s, i) => s.classList.toggle('on', i === on));
}
const schedule = () => {
  if (!ticking) {
    ticking = true;
    requestAnimationFrame(measure);
  }
};
addEventListener('scroll', schedule, { passive: true });
addEventListener('resize', schedule);
measure();

// ---- The window's light takes the colour of the part on screen ----

const lit = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (e.isIntersecting) root.style.setProperty('--project', `var(--${e.target.dataset.light})`);
    }
  },
  { rootMargin: '-45% 0px -45% 0px' },
);
document.querySelectorAll('[data-light]').forEach((el) => lit.observe(el));

// ---- Arrivals, once ----

const reveal = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      reveal.unobserve(e.target);
    }
  },
  { rootMargin: '0px 0px -12% 0px' },
);
document.querySelectorAll('[data-reveal]').forEach((el) => reveal.observe(el));

// ---- Clips: the recorded end-to-end demo when it exists, else the screenshot it replaces ----

// The end-to-end clips in docs/media (webm, mp4 and a .webp poster each). A name joins this list once its files
// land; until then its figure shows the screenshot it replaces.
const RECORDED = new Set([
  'demo-board-to-agents',
  'demo-orchestrator',
  'demo-hermes',
  'demo-code-ctrlk',
  'demo-memory-skills',
  'demo-built-with-ava',
]);
const FALLBACK_VIDEO = { 'clip-agent': 'clip-agent.mp4' };
const HAS_LIGHT = new Set(['team', 'code', 'overview', 'board']);
const light = matchMedia('(prefers-color-scheme: light)');
const loaded = new WeakSet();
function load(figure) {
  if (loaded.has(figure)) return;
  loaded.add(figure);
  const video = figure.querySelector('video');
  const clip = figure.dataset.clip;
  const fallback = figure.dataset.fallback;
  if (RECORDED.has(clip)) {
    video.poster = `media/${clip}.webp`;
    for (const type of ['webm', 'mp4']) {
      const source = document.createElement('source');
      source.src = `media/${clip}.${type}`;
      source.type = `video/${type}`;
      video.append(source);
    }
    // Nothing moves on its own under reduced motion: the clip waits for its own play button.
    video.controls = still.matches;
    video.load();
  } else {
    video.poster = `media/${fallback}${HAS_LIGHT.has(fallback) && light.matches ? '-light' : ''}.webp`;
    if (FALLBACK_VIDEO[fallback]) {
      video.src = `media/${FALLBACK_VIDEO[fallback]}`;
      video.load();
    }
  }
}
function play(figure, on) {
  const video = figure.querySelector('video');
  if (!video) return;
  if (on && !still.matches) {
    load(figure);
    if (video.src || video.querySelector('source')) video.play().catch(() => {});
  } else video.pause();
}
// Load a little before a clip arrives; play only what is on screen.
const near = new IntersectionObserver((entries) => entries.forEach((e) => e.isIntersecting && load(e.target)), {
  rootMargin: '600px 0px',
});
// The pinned window stacks its clips: only the one shown there plays.
const shownHere = (f) => !f.closest('.screens') || f.classList.contains('on');
const seen = new IntersectionObserver(
  (entries) => entries.forEach((e) => play(e.target, e.isIntersecting && shownHere(e.target))),
  { threshold: 0.35 },
);
const figures = [...document.querySelectorAll('figure[data-clip]')];
figures.forEach((f) => {
  near.observe(f);
  seen.observe(f);
});

// ---- Features: the step in the middle of the screen picks the clip in the pinned window ----

const steps = [...document.querySelectorAll('.step')];
const screens = [...document.querySelectorAll('.screens figure')];
const ticks = [...document.querySelectorAll('.ticks i')];
const caption = document.querySelector('[data-caption]');
const CAPTIONS = [
  'The board: a task becomes a pull request',
  'An orchestrator starts its team on the board',
  'Hermes answers for every project',
  'Ctrl+K, a diff to accept, a commit',
  'The vault, the skills and the MCP servers',
];
let activeStep = 0;
function selectStep(i) {
  activeStep = i;
  steps.forEach((s, j) => s.classList.toggle('on', i === j));
  ticks.forEach((t, j) => t.classList.toggle('on', i === j));
  if (narrow.matches) return;
  screens.forEach((f, j) => {
    f.classList.toggle('on', i === j);
    play(f, i === j);
  });
  caption.textContent = CAPTIONS[i];
}
const stepper = new IntersectionObserver(
  (entries) => {
    for (const e of entries) if (e.isIntersecting) selectStep(Number(e.target.dataset.step));
  },
  { rootMargin: '-48% 0px -48% 0px' },
);
steps.forEach((s) => stepper.observe(s));
selectStep(0);

// On a narrow screen each step shows its own clip under its text; the same figure moves, nothing loads twice.
function placeClips() {
  screens.forEach((f, i) => {
    f.classList.add('clip');
    if (narrow.matches) {
      f.classList.add('on');
      steps[i].append(f);
    } else {
      f.classList.toggle('on', i === activeStep);
      document.querySelector('.screens').append(f);
    }
  });
  measure();
}
narrow.addEventListener('change', placeClips);
if (narrow.matches) placeClips();

// ---- For everyone: the segmented control slides its pill and swaps the text and the screen ----

const tabs = [...document.querySelectorAll('.segmented [role="tab"]')];
const pill = document.querySelector('.segmented .pill');
const texts = [...document.querySelectorAll('.persona-text > div')];
const shots = [...document.querySelectorAll('.persona-shots picture')];
const panel = document.getElementById('persona');
let persona = 0;
const placePill = () => {
  const tab = tabs[persona];
  pill.style.width = `${tab.offsetWidth}px`;
  pill.style.transform = `translateX(${tab.offsetLeft - 4}px)`;
};
function choose(i) {
  persona = i;
  tabs.forEach((t, j) => {
    t.setAttribute('aria-selected', String(i === j));
    t.tabIndex = i === j ? 0 : -1;
  });
  texts.forEach((t, j) => t.classList.toggle('on', i === j));
  shots.forEach((s, j) => s.classList.toggle('on', i === j));
  panel.setAttribute('aria-labelledby', tabs[i].id);
  placePill();
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => choose(i));
  tab.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const j = (i + step + tabs.length) % tabs.length;
    tabs[j].focus();
    choose(j);
  });
});
addEventListener('resize', placePill);
document.fonts.ready.then(placePill);
placePill();

// A screen leans a little toward the pointer.
document.querySelectorAll('[data-tilt]').forEach((el) => {
  if (still.matches || matchMedia('(hover: none)').matches) return;
  el.addEventListener('pointermove', (e) => {
    const r = el.getBoundingClientRect();
    el.style.setProperty('--rx', `${((e.clientX - r.left) / r.width - 0.5) * 5}deg`);
    el.style.setProperty('--ry', `${((e.clientY - r.top) / r.height - 0.5) * -4}deg`);
  });
  el.addEventListener('pointerleave', () => {
    el.style.setProperty('--rx', '0deg');
    el.style.setProperty('--ry', '0deg');
  });
});

// ---- The live demo: a board, an agent picker and sessions, scripted ----

const AGENTS = {
  claude: { name: 'Claude Code', cli: 'claude', bullet: '⏺', icon: '<svg><use href="icons.svg#i-claude" /></svg>' },
  codex: { name: 'Codex', cli: 'codex', bullet: '•', icon: '<svg><use href="icons.svg#i-openai" /></svg>' },
  cursor: { name: 'Cursor', cli: 'cursor-agent', bullet: '●', icon: '<img src="agents/cursor.png" alt="" />' },
  kilo: { name: 'Kilo', cli: 'kilo', bullet: '●', icon: '<i class="kilo"></i>' },
  antigravity: { name: 'Antigravity', cli: 'agy', bullet: '●', icon: '<img src="agents/antigravity.png" alt="" />' },
};
const TYPE_ICON =
  '<svg class="type" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 9.6 6.4 14.5 8 9.6 9.6 8 14.5 6.4 9.6 1.5 8l4.9-1.6Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';

const demo = document.getElementById('demo');
const cols = Object.fromEntries([...demo.querySelectorAll('.col')].map((c) => [c.dataset.col, c]));
const tabStrip = demo.querySelector('.tabs');
const term = demo.querySelector('.term');
let agent = 'claude';
let nextId = 17;
let nextPr = 231;
let touched = false;
const sessions = [];
let shown = null;

const tasks = [
  { id: 'STO-8', title: 'Receipt email in the shopper’s language', col: 'todo', est: '1h 30m' },
  { id: 'STO-11', title: 'Address autocomplete', col: 'todo', est: '1h' },
  { id: 'STO-9', title: 'Coupon codes at checkout', col: 'todo', est: '2h' },
  { id: 'STO-7', title: 'Partial refunds from the back office', col: 'progress', est: '5h', agent: 'codex' },
  { id: 'STO-6', title: 'Idempotency keys on payment intents', col: 'review', est: '3h', agent: 'claude', pr: 212 },
  { id: 'STO-2', title: 'One-page checkout layout', col: 'done', est: '4h', agent: 'claude', pr: 198 },
];
const nodes = new Map();

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mark = (kind, state) =>
  `<span class="mark m-${kind}"${state ? ` data-state="${state}"` : ''}>${AGENTS[kind].icon}</span>`;

function cardHtml(t) {
  const who = t.agent ? AGENTS[t.agent].name : '';
  const state = { progress: 'working', review: 'waiting', done: 'done' }[t.col];
  let foot = '';
  if (t.col === 'progress') foot = `${mark(t.agent, 'working')}<span><b>${who}</b> working</span>`;
  if (t.col === 'review') foot = `${mark(t.agent, 'waiting')}<span><b>${who}</b> waits for your review</span>`;
  let act = '';
  if (t.col === 'todo')
    act = `<button class="card-act" type="button" data-start>Start with ${AGENTS[agent].name}</button>`;
  if (t.col === 'review' && t.mine) act = '<button class="card-act go" type="button" data-merge>Merge</button>';
  return `<div class="card-top">${TYPE_ICON}<span>${t.id}</span>${t.agent && t.col === 'done' ? mark(t.agent, state) : ''}</div>
    <p class="card-title">${esc(t.title)}</p>
    <div class="chips"><span class="chip">${t.est}</span>${t.pr ? `<span class="chip pr">#${t.pr}</span>` : ''}</div>
    ${act}${foot ? `<div class="card-foot">${foot}</div>` : ''}`;
}

function render(animate = true) {
  // FLIP: where each card was, where it goes, and a short glide between.
  const before = new Map([...nodes].map(([id, el]) => [id, el.getBoundingClientRect()]));
  for (const t of tasks) {
    let el = nodes.get(t.id);
    if (!el) {
      el = document.createElement('article');
      el.className = 'card';
      el.dataset.id = t.id;
      nodes.set(t.id, el);
    }
    el.dataset.col = t.col;
    el.innerHTML = cardHtml(t);
    const col = cols[t.col];
    const form = col.querySelector('form');
    if (form) col.insertBefore(el, form);
    else col.append(el);
  }
  for (const [name, col] of Object.entries(cols)) {
    col.querySelector('.count').textContent = tasks.filter((t) => t.col === name).length;
  }
  if (!animate || still.matches) return;
  for (const [id, el] of nodes) {
    const a = before.get(id);
    if (!a) {
      el.animate(
        [
          { opacity: 0, transform: 'translateY(-6px)' },
          { opacity: 1, transform: 'none' },
        ],
        {
          duration: 320,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        },
      );
      continue;
    }
    const b = el.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
      duration: 560,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    });
  }
}

// What the agent does, by the task's words: believable files for Halden's store.
function script(t, kind) {
  const a = AGENTS[kind];
  const slug = t.title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9 ]/g, '')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['the', 'and', 'for', 'from', 'with', 'into'].includes(w))
    .slice(0, 3)
    .join('-');
  const w = t.title.toLowerCase();
  const dir = slug || 'feature';
  let files = [`src/${dir}/index.ts`, `src/${dir}/${dir}.test.ts`];
  if (w.includes('email')) files = ['src/emails/Receipt.tsx', 'src/i18n/receipt.json'];
  if (w.includes('address')) files = ['src/checkout/AddressField.tsx', 'src/checkout/places.ts'];
  if (w.includes('coupon')) files = ['src/checkout/coupons.ts', 'src/checkout/Summary.tsx'];
  const pr = nextPr++;
  t.prNext = pr;
  return [
    ['dim', `$ ${a.cli}   ~/halden/store`],
    ['tool', 'ava-boards · get_task', t.id],
    ['out', `“${t.title}”`],
    ['tool', `git worktree add -b task/${slug}`],
    ['tool', 'ava-boards · update_task', 'In progress'],
    ['tool', `Read ${files[0]}`],
    ['tool', `Update ${files[0]}`, '+38 −6'],
    ['tool', `Update ${files[1]}`, '+24'],
    ['tool', 'Bash pnpm test'],
    ['ok', '31 passed'],
    ['tool', 'gh pr create', `#${pr}`],
    ['tool', 'ava-boards · update_task', 'In review'],
    ['say', `Ready for your review: pull request #${pr}, tests pass.`],
  ];
}

function lineHtml(kind, [type, text, extra], color) {
  if (type === 'dim') return `<span class="ln dim">${esc(text)}</span>`;
  if (type === 'out') return `<span class="ln out">⎿ ${esc(text)}</span>`;
  if (type === 'ok') return `<span class="ln out">⎿ <span class="ok">✓ ${esc(text)}</span></span>`;
  if (type === 'say') return `<span class="ln say">${esc(text)}</span>`;
  const board = text.startsWith('ava-boards');
  let tail = '';
  if (extra?.startsWith('+')) {
    // A diff's size: what was added in mint, what was removed in coral.
    const [added, removed] = extra.split(' ');
    tail = ` <span class="ok">${added}</span>${removed ? ` <span class="del">${removed}</span>` : ''}`;
  } else if (extra) tail = ` <span class="${board ? 'board' : ''}">${board ? '→ ' : ''}${esc(extra)}</span>`;
  return `<span class="ln" style="--c: ${color}"><span class="dot">${AGENTS[kind].bullet}</span> <span class="${board ? 'board' : ''}">${esc(text)}</span>${tail}</span>`;
}

const COLORS = {
  claude: 'var(--claude)',
  codex: 'var(--codex)',
  cursor: 'var(--fg)',
  kilo: 'var(--kilo)',
  antigravity: 'var(--antigravity)',
};

function renderTabs() {
  tabStrip.innerHTML = sessions
    .map(
      (s, i) =>
        `<button role="tab" type="button" aria-selected="${s === shown}" data-session="${i}">${mark(s.kind, s.done ? 'done' : 'working')}<span>${esc(s.task.title)}</span></button>`,
    )
    .join('');
}
function show(s) {
  shown = s;
  renderTabs();
  term.innerHTML =
    s.lines.map((l) => lineHtml(s.kind, l, COLORS[s.kind])).join('') + (s.done ? '' : '<span class="caret"></span>');
  term.scrollTop = term.scrollHeight;
}
tabStrip.addEventListener('click', (e) => {
  const b = e.target.closest('[data-session]');
  if (b) show(sessions[Number(b.dataset.session)]);
});

function start(t) {
  if (t.col !== 'todo') return;
  t.col = 'progress';
  t.agent = agent;
  t.mine = true;
  render();
  // On a phone the columns scroll sideways: bring In progress into view.
  const strip = demo.querySelector('.columns');
  if (strip.scrollWidth > strip.clientWidth) strip.scrollTo({ left: cols.progress.offsetLeft - 6, behavior: 'smooth' });
  const s = { task: t, kind: agent, lines: [], done: false, script: script(t, agent) };
  sessions.push(s);
  if (sessions.length > 4) sessions.shift();
  show(s);
  let i = 0;
  const step = () => {
    s.lines.push(s.script[i++]);
    if (i >= s.script.length) {
      s.done = true;
      t.col = 'review';
      t.pr = t.prNext;
      render();
      cheer();
    }
    if (shown === s) show(s);
    else renderTabs();
    if (!s.done) setTimeout(step, still.matches ? 220 : 520 + Math.random() * 420);
  };
  setTimeout(step, still.matches ? 0 : 450);
}

demo.addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const t = tasks.find((x) => x.id === card.dataset.id);
  if (e.target.closest('[data-start]')) {
    touched = true;
    start(t);
  } else if (e.target.closest('[data-merge]')) {
    t.col = 'done';
    t.mine = false;
    render();
  }
});

demo.querySelectorAll('.picker button').forEach((b) =>
  b.addEventListener('click', () => {
    agent = b.dataset.agent;
    demo.querySelectorAll('.picker button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    touched = true;
    render(false);
  }),
);

demo.querySelector('.new-task').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const title = input.value.trim();
  if (!title) return;
  input.value = '';
  touched = true;
  const todo = tasks.filter((t) => t.col === 'todo');
  // Four waiting tasks at most: the oldest makes room.
  if (todo.length >= 4) {
    tasks.splice(tasks.indexOf(todo[0]), 1);
    nodes.get(todo[0].id)?.remove();
    nodes.delete(todo[0].id);
  }
  tasks.push({ id: `STO-${nextId++}`, title, col: 'todo', est: '1h' });
  render();
});

// Drag a card from To do onto In progress: pointer events, so it works with a finger too.
let drag = null;
demo.addEventListener('pointerdown', (e) => {
  const card = e.target.closest('.card[data-col="todo"]');
  if (!card || e.target.closest('button') || e.button !== 0) return;
  const r = card.getBoundingClientRect();
  drag = { card, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, ghost: null, w: r.width };
  card.setPointerCapture(e.pointerId);
});
demo.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.ghost = drag.card.cloneNode(true);
    drag.ghost.classList.add('ghost');
    drag.ghost.style.setProperty('--w', `${drag.w}px`);
    document.body.append(drag.ghost);
    drag.card.classList.add('lifted');
  }
  drag.ghost.style.left = `${e.clientX - drag.dx}px`;
  drag.ghost.style.top = `${e.clientY - drag.dy}px`;
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.col');
  cols.progress.classList.toggle('target', over === cols.progress);
});
const drop = (e) => {
  if (!drag) return;
  const { card, ghost } = drag;
  drag = null;
  cols.progress.classList.remove('target');
  card.classList.remove('lifted');
  if (!ghost) return;
  ghost.remove();
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.col');
  if (over === cols.progress) {
    touched = true;
    start(tasks.find((t) => t.id === card.dataset.id));
  }
};
demo.addEventListener('pointerup', drop);
demo.addEventListener('pointercancel', drop);

render(false);

// The first run plays itself once the demo is on screen, unless the visitor got there first.
const intro = new IntersectionObserver(
  ([e]) => {
    if (!e.isIntersecting) return;
    intro.disconnect();
    setTimeout(
      () => {
        if (touched) return;
        start(tasks.find((t) => t.id === 'STO-8'));
        setTimeout(() => demo.querySelector('[data-start]')?.classList.add('invite'), 8000);
      },
      still.matches ? 600 : 1400,
    );
  },
  { threshold: 0.3 },
);
intro.observe(demo);

// ---- AVA builds itself: the latest releases, live from GitHub ----

const ago = (date) => {
  const m = Math.round((Date.now() - new Date(date)) / 60000);
  if (m < 60) return `${Math.max(1, m)} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
};
fetch('https://api.github.com/repos/TheoBIET/AVA-Code/releases?per_page=100')
  .then((r) => (r.ok ? r.json() : null))
  .then((releases) => {
    if (!Array.isArray(releases) || !releases.length) return;
    const published = releases.filter((r) => !r.draft && r.published_at);
    const week = published.filter((r) => Date.now() - new Date(r.published_at) < 7 * 864e5).length;
    const feed = document.querySelector('[data-feed]');
    feed.innerHTML = published
      .slice(0, 5)
      .map(
        (r) => `<li><a href="${r.html_url}"><span class="tagname">${esc(r.tag_name)}</span>
          <span class="kind${r.prerelease ? '' : ' stable'}">${r.prerelease ? 'Experimental' : 'Stable'}</span>
          <time datetime="${r.published_at}">${ago(r.published_at)}</time></a></li>`,
      )
      .join('');
    const pulse = document.querySelector('[data-pulse]');
    pulse.innerHTML = `<span><b class="num">${week}</b> releases in the last 7 days</span><span>Latest <b>${ago(published[0].published_at)}</b></span>`;
    pulse.hidden = false;
    const stable = published.find((r) => !r.prerelease);
    if (stable) {
      const version = document.querySelector('[data-version]');
      version.textContent = `. Latest ${stable.tag_name}`;
      version.hidden = false;
    }
  })
  .catch(() => {});

// ---- AVA in the hero: its idle animation (lottie-web's light player, MIT, self-hosted in vendor/), happy once each
// time an agent of the demo finishes. The static picture stays under reduced motion or if anything fails. ----

const ava = document.querySelector('[data-ava]');
let avaIdle = null;
let avaHappy = null;
function lottieBox(data, loop) {
  const box = document.createElement('div');
  box.className = 'ava-anim';
  box.setAttribute('aria-hidden', 'true');
  ava.append(box);
  return globalThis.lottie.loadAnimation({
    container: box,
    renderer: 'svg',
    loop,
    autoplay: loop,
    animationData: data,
  });
}
function cheer() {
  if (!avaIdle || !avaHappy) return;
  ava.classList.add('happy');
  avaHappy.goToAndPlay(0, true);
}
if (ava && !still.matches) {
  const start = () => {
    const script = document.createElement('script');
    script.src = 'vendor/lottie_light.min.js';
    script.onload = async () => {
      try {
        const [idle, happy] = await Promise.all(
          ['ava/idle.json', 'ava/happy.json'].map((src) => fetch(src).then((r) => r.json())),
        );
        avaIdle = lottieBox(idle, true);
        avaHappy = lottieBox(happy, false);
        avaHappy.addEventListener('complete', () => ava.classList.remove('happy'));
        avaIdle.addEventListener('DOMLoaded', () => ava.classList.add('animated'));
      } catch {
        // The static AVA stays.
      }
    };
    document.head.append(script);
  };
  if (document.readyState === 'complete') start();
  else addEventListener('load', start);

  // AVA leans a little toward the pointer.
  if (!matchMedia('(hover: none)').matches) {
    addEventListener(
      'pointermove',
      (e) => {
        const r = ava.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) / innerWidth;
        const dy = (e.clientY - (r.top + r.height / 2)) / innerHeight;
        ava.style.setProperty('--lx', `${(dx * 10).toFixed(2)}px`);
        ava.style.setProperty('--ly', `${(dy * 8).toFixed(2)}px`);
      },
      { passive: true },
    );
  }
}
