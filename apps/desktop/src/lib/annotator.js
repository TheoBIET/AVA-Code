// AVA's element picker, run inside a page of the built-in browser (the idea comes from Orca's browser "grab"). While
// selecting, it outlines the element under the pointer with its component or tag, pins one on a click and asks what
// must change; numbered markers stay on the annotated elements, through scrolling. The page gets none of those clicks.
// Installed once per document: AVA calls `__avaAnnotate.sync(selecting, markers, accent)` to turn picking on or off and
// redraw the markers, and `drain()` to take the notes saved (and an Esc) since it last asked.
(function () {
  if (window.__avaAnnotate) return;

  const NOTE_MAX = 2000;
  const TEXT_MAX = 120;
  const KEPT_ATTRIBUTES = [
    'role',
    'aria-label',
    'href',
    'data-testid',
    'data-test',
    'name',
    'type',
    'placeholder',
    'alt',
    'title',
  ];
  // Wrappers that say nothing about where the element is written.
  const SKIPPED_COMPONENTS =
    /^(Fragment|Root|Routes|Route|Outlet|Provider|Consumer|Profiler|Suspense|StrictMode|Link|Slot|Primitive)$|(Boundary|Router|Provider|Consumer|Context|Wrapper)$/;

  const queue = [];
  let selecting = false;
  let accent = '#5a5fe4';
  let markers = [];
  let ui = null;
  let hovered = null;
  let pinned = null;
  let frame = 0;

  // Selectors.

  function cssEscape(value) {
    try {
      return CSS.escape(value);
    } catch {
      return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => '\\' + ch);
    }
  }

  // Generated class names (CSS modules, styled-components, emotion) change with every build: never in a selector.
  function generated(name) {
    return (
      name.length > 40 ||
      /^(css|sc|jsx|emotion|svelte)-[\w-]+$/.test(name) ||
      /__[\w-]*[A-Za-z0-9]{5}$/.test(name) ||
      (/^[A-Za-z0-9_-]{8,}$/.test(name) && /\d/.test(name) && /[A-Z]/.test(name) && /[a-z]/.test(name))
    );
  }

  // Utility classes (Tailwind's `p-4`, `hover:bg-x`, `w-[12px]`) describe the look, not the element.
  function utility(name) {
    return /[:[\]/!.]/.test(name) || /^-?[a-z]{1,3}-\d/.test(name);
  }

  function stableClasses(el, max) {
    const out = [];
    const list = el.classList || [];
    for (let i = 0; i < list.length && out.length < max; i++) {
      const name = list[i];
      if (name && !generated(name) && !utility(name)) out.push(name);
    }
    return out;
  }

  function stableId(el) {
    const id = el.id;
    // React's useId (`:r1:`, `«r1»`) and numbered ids change between renders.
    if (!id || /^[:«]|[:»]$/.test(id) || /\d{3,}/.test(id) || generated(id)) return null;
    return id;
  }

  function part(el) {
    const tag = el.tagName.toLowerCase();
    const id = stableId(el);
    if (id) return tag + '#' + cssEscape(id);
    const test = el.getAttribute && (el.getAttribute('data-testid') || el.getAttribute('data-test'));
    if (test && test.length < 60) {
      const attr = el.getAttribute('data-testid') ? 'data-testid' : 'data-test';
      return tag + '[' + attr + '="' + test.replace(/["\\]/g, '\\$&') + '"]';
    }
    return (
      tag +
      stableClasses(el, 2)
        .map((name) => '.' + cssEscape(name))
        .join('')
    );
  }

  function nthOfType(el) {
    let index = 1;
    let many = false;
    for (let sibling = el.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.tagName === el.tagName) {
        index++;
        many = true;
      }
    }
    for (let sibling = el.nextElementSibling; !many && sibling; sibling = sibling.nextElementSibling) {
      if (sibling.tagName === el.tagName) many = true;
    }
    return many ? ':nth-of-type(' + index + ')' : '';
  }

  function matches(doc, selector, el) {
    try {
      const found = doc.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch {
      return false;
    }
  }

  // The shortest selector, built from the element up, that finds this element and no other: an id or test id ends it,
  // a position among same-tag siblings is added only where it is needed.
  function selectorFor(el) {
    const doc = el.ownerDocument || document;
    const parts = [];
    for (let current = el; current && current.nodeType === 1 && parts.length < 12; current = current.parentElement) {
      const tag = current.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      let piece = part(current);
      const candidate = [piece].concat(parts).join(' > ');
      if (matches(doc, candidate, el)) return candidate;
      if (!stableId(current)) piece += nthOfType(current);
      parts.unshift(piece);
      const selector = parts.join(' > ');
      if (matches(doc, selector, el)) return selector;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  // What the element is.

  function text(el) {
    const raw = (el.innerText !== undefined ? el.innerText : el.textContent) || '';
    const flat = raw.replace(/\s+/g, ' ').trim();
    return flat.length > TEXT_MAX ? flat.slice(0, TEXT_MAX - 1) + '…' : flat;
  }

  function attributes(el) {
    const out = {};
    for (const name of KEPT_ATTRIBUTES) {
      const value = el.getAttribute(name);
      if (value) out[name] = value.length > 200 ? value.slice(0, 199) + '…' : value;
    }
    return out;
  }

  function cleanPath(path) {
    return String(path)
      .replace(/[?#].*$/, '')
      .replace(/^(webpack-internal|webpack|turbopack):\/\/\/(\[project\]\/|\.\/)?/, '')
      .replace(/^https?:\/\/[^/]+\//, '')
      .replace(/^file:\/\//, '')
      .replace(/^\/@fs\//, '/')
      .replace(/^\.\//, '');
  }

  function componentName(type) {
    if (!type || typeof type === 'string') return null;
    const name =
      type.displayName ||
      type.name ||
      (type.render && (type.render.displayName || type.render.name)) ||
      (type.type && (type.type.displayName || type.type.name));
    return name && name.length > 1 && !SKIPPED_COMPONENTS.test(name) ? name : null;
  }

  // React 19 keeps where an element was created as a stack (`_debugStack`); the first frame outside React's own files
  // is the component's JSX, as the dev server serves it.
  function stackSource(stack) {
    const lines = String((stack && stack.stack) || '').split('\n');
    for (const line of lines) {
      const found = /(?:\(|at |@)((?:https?|file|webpack[\w-]*):\/\/[^\s)]+?):(\d+):\d+\)?\s*$/.exec(line);
      if (!found) continue;
      const file = cleanPath(found[1]);
      if (/node_modules|\.vite\/deps|react-dom|react-jsx|jsx-dev-runtime|\/react\.|chunk-/.test(file)) continue;
      return file + ':' + found[2];
    }
    return null;
  }

  // The component that renders the element and the file and line it is written at, when the page says so: React's
  // dev builds, Vue's and Svelte's, and the data-* attributes inspector plugins add.
  function framework(el) {
    /** @type {{ component: string | null, source: string | null }} */
    const out = { component: null, source: null };
    try {
      const key = Object.keys(el).find(
        (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
      );
      for (let fiber = key ? el[key] : null, depth = 0; fiber && depth < 40; fiber = fiber.return, depth++) {
        const name = componentName(fiber.type || fiber.elementType);
        if (!out.source) {
          const source = fiber._debugSource;
          if (source && source.fileName) out.source = cleanPath(source.fileName) + ':' + source.lineNumber;
          else if (fiber._debugStack) out.source = stackSource(fiber._debugStack);
        }
        if (name && !out.component) out.component = name;
        if (out.component && out.source) break;
      }
      if (!out.component) {
        for (let node = el; node && !out.component; node = node.parentElement) {
          const vue = node.__vueParentComponent;
          if (vue && vue.type) {
            out.component = vue.type.name || vue.type.__name || null;
            if (vue.type.__file) out.source = cleanPath(vue.type.__file);
          }
        }
      }
      const svelte = el.__svelte_meta && el.__svelte_meta.loc;
      if (svelte && !out.source) out.source = cleanPath(svelte.file) + ':' + svelte.line;
      const tagged = el.closest && el.closest('[data-inspector-relative-path],[data-source-file],[data-loc]');
      if (tagged && !out.source) {
        const file = tagged.getAttribute('data-inspector-relative-path') || tagged.getAttribute('data-source-file');
        const line = tagged.getAttribute('data-inspector-line') || tagged.getAttribute('data-source-line');
        out.source = file ? cleanPath(file) + (line ? ':' + line : '') : tagged.getAttribute('data-loc');
      }
    } catch {
      // A page's own objects can throw on access: what was found so far stays.
    }
    return out;
  }

  function describe(el) {
    const rect = el.getBoundingClientRect();
    const found = framework(el);
    const id = el.id || null;
    return {
      url: location.href,
      title: document.title || '',
      selector: selectorFor(el),
      tag: el.tagName.toLowerCase(),
      elementId: id,
      classes: Array.from(el.classList || []).slice(0, 12),
      text: text(el) || null,
      attributes: attributes(el),
      rect: {
        x: Math.round(rect.left + window.scrollX),
        y: Math.round(rect.top + window.scrollY),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      component: found.component,
      source: found.source,
    };
  }

  function labelFor(el) {
    const found = framework(el);
    const tag = el.tagName.toLowerCase();
    const classes = stableClasses(el, 1);
    let plain = tag;
    if (stableId(el)) plain = tag + '#' + el.id;
    else if (classes.length) plain = tag + '.' + classes[0];
    return found.component ? '<' + found.component + '> ' + plain : plain;
  }

  // The overlay: a host over the page, its parts in a shadow root so the page's CSS does not reach them.

  function mount() {
    if (ui && ui.host.isConnected) return ui;
    const host = document.createElement('ava-annotate');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;';
    const shadow = host.attachShadow({ mode: 'open' });
    const css =
      ':host{all:initial}' +
      '*{box-sizing:border-box;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif}' +
      '.surface{position:fixed;inset:0;cursor:crosshair;display:none;pointer-events:auto}' +
      '.box{position:fixed;display:none;pointer-events:none;border:1.5px solid var(--accent);border-radius:3px;' +
      'background:color-mix(in srgb,var(--accent) 10%,transparent)}' +
      '.label{position:fixed;display:none;pointer-events:none;padding:2px 6px;border-radius:4px;white-space:nowrap;' +
      'max-width:320px;overflow:hidden;text-overflow:ellipsis;background:var(--accent);color:#fff;font-weight:500}' +
      '.marker{position:fixed;pointer-events:none;border:1.5px dashed var(--accent);border-radius:3px}' +
      '.marker b{position:absolute;top:-10px;left:-10px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;' +
      'background:var(--accent);color:#fff;font-weight:600;text-align:center;line-height:20px;' +
      'box-shadow:0 1px 3px rgba(0,0,0,.3)}' +
      '.note{position:fixed;display:none;pointer-events:auto;width:300px;padding:8px;border-radius:10px;' +
      'background:#1c1d22;color:#ececef;box-shadow:0 8px 28px rgba(0,0,0,.35),0 0 0 1px rgba(255,255,255,.08)}' +
      '.note input{width:100%;height:30px;padding:0 8px;border-radius:6px;border:1px solid rgba(255,255,255,.12);' +
      'background:#17181c;color:#ececef;outline:none;font-size:13px}' +
      '.note input:focus{border-color:var(--accent)}' +
      '.note p{margin:6px 2px 0;color:#84858e;font-size:11px}' +
      '.note .what{margin:0 2px 6px;color:#a2a3ac;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}';
    // A constructed sheet, then built nodes: pages with a strict CSP or Trusted Types refuse inline <style> and HTML.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      shadow.appendChild(style);
    }
    const make = (tag, className, parent = shadow) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      parent.appendChild(node);
      return node;
    };
    const layer = make('div', 'markers');
    const surface = make('div', 'surface');
    const box = make('div', 'box');
    const label = make('div', 'label');
    const note = make('div', 'note');
    const what = make('div', 'what', note);
    const input = make('input', '', note);
    input.placeholder = 'What should change?';
    input.maxLength = NOTE_MAX;
    make('p', '', note).textContent = 'Enter to save · Esc to cancel';
    document.documentElement.appendChild(host);
    ui = { host, surface, box, label, layer, note, what, input };
    ui.surface.addEventListener('mousemove', onMove);
    ui.surface.addEventListener('click', onPick);
    ui.input.addEventListener('keydown', onNoteKey);
    // The page never hears of what happens in the overlay: its listeners on the document and the window stay quiet.
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    for (const type of ['keydown', 'keyup', 'keypress', 'input', 'beforeinput', 'focusin', 'focusout']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    window.addEventListener('keydown', onKey, true);
    // The page can move under the markers without scrolling (content loading, an accordion opening).
    setInterval(() => {
      if (markers.length || selecting) schedule();
    }, 400);
    return ui;
  }

  // The element under the pointer, beneath the overlay.
  function hit(x, y) {
    ui.surface.style.pointerEvents = 'none';
    const el = document.elementFromPoint(x, y);
    ui.surface.style.pointerEvents = '';
    if (!el || el === ui.host || el === document.documentElement || el === document.body) return null;
    return el;
  }

  function onMove(e) {
    if (pinned) return;
    hovered = hit(e.clientX, e.clientY);
    schedule();
  }

  function onPick(e) {
    e.preventDefault();
    if (pinned) {
      closeNote();
      return;
    }
    const el = hit(e.clientX, e.clientY);
    if (!el) return;
    pinned = el;
    hovered = el;
    ui.what.textContent = labelFor(el);
    ui.input.value = '';
    ui.note.style.display = 'block';
    draw();
    ui.input.focus();
  }

  function onNoteKey(e) {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      const note = ui.input.value.trim();
      if (note && pinned) {
        const annotation = describe(pinned);
        annotation.note = note;
        queue.push({ kind: 'add', annotation });
        // Shown at once; AVA numbers it for good with its next sync.
        markers.push({ n: markers.length + 1, el: pinned, selector: annotation.selector });
      }
      closeNote();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeNote();
    }
  }

  function closeNote() {
    pinned = null;
    if (!ui) return;
    ui.note.style.display = 'none';
    ui.input.blur();
    draw();
  }

  function onKey(e) {
    if (!selecting || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (pinned) closeNote();
    else queue.push({ kind: 'exit' });
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function place(node, rect) {
    node.style.left = rect.left + 'px';
    node.style.top = rect.top + 'px';
    node.style.width = rect.width + 'px';
    node.style.height = rect.height + 'px';
  }

  function draw() {
    frame = 0;
    if (!ui) return;
    ui.host.style.setProperty('--accent', accent);
    ui.surface.style.display = selecting ? 'block' : 'none';
    const target = selecting ? pinned || hovered : null;
    const rect = target && target.isConnected ? target.getBoundingClientRect() : null;
    if (rect && rect.width + rect.height > 0) {
      place(ui.box, rect);
      ui.box.style.display = 'block';
      ui.label.textContent = labelFor(target) + '  ' + Math.round(rect.width) + '×' + Math.round(rect.height);
      ui.label.style.display = pinned ? 'none' : 'block';
      ui.label.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 330)) + 'px';
      ui.label.style.top = (rect.top > 26 ? rect.top - 24 : rect.bottom + 4) + 'px';
    } else {
      ui.box.style.display = 'none';
      ui.label.style.display = 'none';
    }
    if (pinned && rect) {
      const below = rect.bottom + 8 + 90 < window.innerHeight;
      ui.note.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 308)) + 'px';
      ui.note.style.top = (below ? rect.bottom + 8 : Math.max(8, rect.top - 98)) + 'px';
    }
    drawMarkers();
  }

  function drawMarkers() {
    const layer = ui.layer;
    while (layer.children.length > markers.length) layer.lastChild.remove();
    markers.forEach((marker, i) => {
      let node = layer.children[i];
      if (!node) {
        node = document.createElement('div');
        node.className = 'marker';
        node.appendChild(document.createElement('b'));
        layer.appendChild(node);
      }
      if (!marker.el || !marker.el.isConnected) {
        try {
          marker.el = document.querySelector(marker.selector);
        } catch {
          marker.el = null;
        }
      }
      const rect = marker.el ? marker.el.getBoundingClientRect() : null;
      node.style.display = rect && rect.width + rect.height > 0 ? 'block' : 'none';
      if (rect) place(node, rect);
      node.firstChild.textContent = String(marker.n);
    });
  }

  window.__avaAnnotate = {
    sync(on, list, color) {
      mount();
      selecting = Boolean(on);
      if (color) accent = color;
      if (!selecting) {
        hovered = null;
        closeNote();
      }
      markers = (list || []).map((m) => ({ n: m.n, selector: m.selector, el: null }));
      draw();
      return true;
    },
    drain() {
      return queue.splice(0, queue.length);
    },
    selectorFor,
    framework,
    describe,
  };
})();
