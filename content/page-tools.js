// QA Kit page tools (Test tab → More checks): field rules, keyboard order, text stress and
// page-side site data clearing. Every change these tools make to the page can be undone; state
// lives on window so a re-injected copy of this script still knows what to put back.
(function (root) {
  const STATE = root.__SFFA_PAGE_TOOLS_STATE__ || (root.__SFFA_PAGE_TOOLS_STATE__ = {
    values: [],      // [{ el, value }] field values before "Fill Unicode & long text"
    texts: [],       // [{ node, original, changed }] text nodes before "Lengthen page text"
    dir: null,       // { had, value } html[dir] before "Flip to right-to-left"
    overlays: {}     // name → overlay host element
  });
  const doc = root.document;
  const MAX_ROWS = 300;

  // ---------------- shared helpers ----------------
  const clean = text => String(text || '').replace(/\s+/g, ' ').trim();
  const isOurs = el => !!el?.closest?.('[data-qa-kit-overlay]');

  /** Visible on screen: rendered, not hidden by CSS, has a size. */
  function visible(el) {
    if (root.SFFADeepDOM?.visible) return root.SFFADeepDOM.visible(el);
    if (!el?.isConnected) return false;
    const r = el.getBoundingClientRect();
    const s = root.getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  }

  /** A readable name for a control: ARIA label, <label>, placeholder, title, then name/id. */
  function controlLabel(el) {
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map(id => doc.getElementById(id)?.textContent || '').join(' ');
    const labels = Array.from(el.labels || []).map(l => l.textContent).join(' ');
    const own = el.matches('button, a, summary, [role="button"], [role="link"], [role="tab"]') ? el.textContent : '';
    return clean(el.getAttribute('aria-label') || by || labels || el.getAttribute('placeholder') || el.getAttribute('title')
      || own || el.getAttribute('alt') || el.name || el.id || el.tagName.toLowerCase()).slice(0, 80);
  }

  /** Writes a value like a person would (native setter + input/change), so frameworks see it. */
  function writeValue(el, value) {
    if (root.SFFAAdvancedFiller?.write) return root.SFFAAdvancedFiller.write(el, value);
    const proto = el.tagName === 'TEXTAREA' ? root.HTMLTextAreaElement.prototype : root.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value));
    el.dispatchEvent(new root.Event('input', { bubbles: true }));
    el.dispatchEvent(new root.Event('change', { bubbles: true }));
    return el.value === String(value);
  }

  /** Horizontal scroll on the whole page (content wider than the window). */
  function pageOverflow() {
    const el = doc.documentElement;
    return Math.max(0, Math.round(Math.max(el.scrollWidth, doc.body?.scrollWidth || 0) - root.innerWidth));
  }

  /**
   * A page overlay for badges and outlines: one absolutely positioned host per tool, drawn in a closed
   * shadow root and ignored by the mouse, so the page's own layout, styles and clicks are untouched.
   */
  function overlay(name) {
    removeOverlay(name);
    const host = doc.createElement('div');
    host.setAttribute('data-qa-kit-overlay', name);
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;margin:0;padding:0;border:0;z-index:2147483646;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = doc.createElement('style');
    style.textContent = `
      .badge{position:absolute;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#2554d8;color:#fff;font:600 11px/18px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff}
      .badge.warn{background:#c2410c}
      .box{position:absolute;box-sizing:border-box;border:2px dashed #c2410c;border-radius:3px}
      .box.info{border-color:#2554d8}`;
    shadow.appendChild(style);
    (doc.body || doc.documentElement).appendChild(host);
    STATE.overlays[name] = host;
    return {
      badge(el, text, warn) {
        const r = el.getBoundingClientRect();
        const b = doc.createElement('span');
        b.className = `badge${warn ? ' warn' : ''}`;
        b.textContent = text;
        b.style.left = `${Math.max(0, r.left + root.scrollX - 6)}px`;
        b.style.top = `${Math.max(0, r.top + root.scrollY - 9)}px`;
        shadow.appendChild(b);
      },
      box(el, info) {
        const r = el.getBoundingClientRect();
        const b = doc.createElement('span');
        b.className = `box${info ? ' info' : ''}`;
        Object.assign(b.style, { left: `${r.left + root.scrollX - 2}px`, top: `${r.top + root.scrollY - 2}px`, width: `${r.width + 4}px`, height: `${r.height + 4}px` });
        shadow.appendChild(b);
      }
    };
  }
  function removeOverlay(name) {
    STATE.overlays[name]?.remove();
    delete STATE.overlays[name];
    doc.querySelectorAll(`[data-qa-kit-overlay="${name}"]`).forEach(el => el.remove());
  }

  // ---------------- 1. Field rules ----------------
  const RULE_FIELDS = 'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), select, textarea';

  /** Hints about rules that are probably missing (heuristics, shown as "check", never as failures). */
  function ruleNotes(el, label) {
    const notes = [];
    const type = (el.getAttribute('type') || (el.tagName === 'INPUT' ? 'text' : el.tagName.toLowerCase())).toLowerCase();
    const words = `${label} ${el.name || ''} ${el.id || ''} ${el.getAttribute('autocomplete') || ''}`.toLowerCase();
    const hasLabel = !!(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.labels?.length);
    if (!hasLabel) notes.push(el.getAttribute('placeholder') ? 'Only a placeholder, no label' : 'No label');
    if (type === 'text' && /e-?mail/.test(words)) notes.push('Looks like an email but type is text');
    if (['text', 'tel', 'number'].includes(type) && /mobile|phone|contact no|whatsapp/.test(words) && !el.getAttribute('pattern') && !el.hasAttribute('maxlength')) notes.push('Phone field without pattern or max length');
    if (type === 'text' && /\b(pin ?code|postal|zip)\b/.test(words) && !el.getAttribute('pattern') && !el.hasAttribute('maxlength')) notes.push('PIN/ZIP field without pattern or max length');
    if (el.getAttribute('pattern') && !el.getAttribute('title') && !el.getAttribute('aria-describedby')) notes.push('Pattern without a hint (title/description)');
    if (type === 'password' && !el.getAttribute('autocomplete')) notes.push('Password without autocomplete');
    return notes;
  }

  /** Lists every visible form field with its validation rules as written in the page. */
  function fieldRules() {
    const all = (root.SFFADeepDOM?.queryAll ? root.SFFADeepDOM.queryAll(RULE_FIELDS) : Array.from(doc.querySelectorAll(RULE_FIELDS)))
      .filter(el => !isOurs(el) && (visible(el) || (el.type === 'file' && visible(el.closest('label') || el.parentElement))));
    const rows = all.slice(0, MAX_ROWS).map((el, index) => {
      const label = controlLabel(el);
      const attr = name => el.getAttribute(name);
      const type = el.tagName === 'INPUT' ? (attr('type') || 'text').toLowerCase() : el.tagName.toLowerCase();
      const rules = {
        required: el.required || attr('aria-required') === 'true',
        minLength: el.hasAttribute('minlength') ? Number(attr('minlength')) : null,
        maxLength: el.hasAttribute('maxlength') ? Number(attr('maxlength')) : null,
        pattern: attr('pattern') || '',
        min: attr('min') || '',
        max: attr('max') || '',
        step: attr('step') || '',
        accept: attr('accept') || '',
        multiple: el.multiple === true,
        autocomplete: attr('autocomplete') || '',
        inputmode: attr('inputmode') || '',
        readOnly: el.readOnly === true,
        disabled: el.disabled === true,
        options: el.tagName === 'SELECT' ? el.options.length : null
      };
      return { n: index + 1, label, type, name: el.name || '', id: el.id || '', placeholder: attr('placeholder') || '', rules, notes: ruleNotes(el, label) };
    });
    return { ok: true, rows, total: all.length, truncated: all.length > MAX_ROWS };
  }

  // ---------------- 2. Keyboard order ----------------
  const FOCUSABLE = 'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable=""], [contenteditable="true"]';
  const NATIVE_FOCUSABLE = 'a[href], area[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable=""], [contenteditable="true"]';
  const INTERACTIVE_ROLES = 'button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|slider|spinbutton|combobox|treeitem';

  /** True when the browser would stop on this element with the Tab key. */
  function tabbable(el) {
    if (isOurs(el) || el.closest('[inert]')) return false;
    if (el.disabled || el.tabIndex < 0) return false;
    if (el.tagName === 'INPUT' && el.type === 'radio' && el.name && !el.checked) {
      // Tab stops once per radio group: on the checked radio, or on the first one when none is checked.
      const group = Array.from(doc.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`)).filter(r => r.form === el.form && !r.disabled);
      if (group.some(r => r.checked) || group[0] !== el) return false;
    }
    return true;
  }

  /** Has a layout box and is not visibility:hidden (on itself or a parent): the browser can focus it. */
  function rendered(el) {
    if (typeof el.checkVisibility === 'function') return el.checkVisibility({ visibilityProperty: true });
    return el.getClientRects().length > 0 && root.getComputedStyle(el).visibility !== 'hidden';
  }
  /** Focusable but not visible: tiny, fully transparent, or placed outside the page. */
  function invisibleToEye(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return true;
    if (r.right + root.scrollX <= 0 || r.bottom + root.scrollY <= 0) return true;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) if (parseFloat(root.getComputedStyle(n).opacity) === 0) return true;
    return false;
  }

  /**
   * Works out the keyboard (Tab) order of the page, numbers it on the page and lists problems:
   * positive tabindex, fields removed from the Tab order, clickable things the keyboard cannot reach,
   * focusable things that cannot be seen, and big jumps back up the page.
   */
  function tabOrder(show) {
    removeOverlay('tab-order');
    if (!show) return { ok: true, hidden: true };
    // The browser skips elements that are not rendered (display:none / visibility:hidden, also on a parent).
    const candidates = Array.from(doc.querySelectorAll(FOCUSABLE)).filter(el => tabbable(el) && rendered(el));
    const positive = candidates.filter(el => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
    const seen = [...positive, ...candidates.filter(el => el.tabIndex === 0)];
    // Rendered and reachable with Tab, but nobody can see it (no size, transparent, or off the page).
    // Custom checkboxes/radios/uploads hide their real input on purpose, and "#" skip links show on focus: not counted.
    const hiddenFocusable = seen.filter(el => !el.matches('input[type="checkbox"], input[type="radio"], input[type="file"], a[href^="#"]') && invisibleToEye(el));

    const removed = Array.from(doc.querySelectorAll('input:not([type="hidden"]), select, textarea, button'))
      .filter(el => !isOurs(el) && !el.disabled && el.tabIndex < 0 && visible(el));
    const unreachable = Array.from(doc.querySelectorAll(`[onclick], [role]`))
      .filter(el => !isOurs(el) && visible(el) && !el.matches(NATIVE_FOCUSABLE) && el.tabIndex < 0
        && (el.hasAttribute('onclick') || new RegExp(`^(${INTERACTIVE_ROLES})$`).test(el.getAttribute('role') || ''))
        && !el.closest('[aria-hidden="true"]'))
      // A role="option" inside a listbox is reached with the arrow keys, not Tab.
      .filter(el => !(el.getAttribute('role') === 'option' && el.closest('[role="listbox"]')) && !(el.getAttribute('role') === 'radio' && el.closest('[role="radiogroup"]')));

    // Jumps: the next Tab stop is far above the previous one (people read top to bottom).
    const jumps = [];
    for (let i = 1; i < seen.length; i++) {
      const prev = seen[i - 1].getBoundingClientRect(), next = seen[i].getBoundingClientRect();
      if (next.top + 200 < prev.top) jumps.push({ from: controlLabel(seen[i - 1]), to: controlLabel(seen[i]), at: i + 1 });
    }

    const draw = overlay('tab-order');
    const problem = new Set([...positive, ...hiddenFocusable]);
    // A hidden custom-checkbox input is numbered at its visible label.
    seen.forEach((el, i) => draw.badge(invisibleToEye(el) && el.labels?.[0] && visible(el.labels[0]) ? el.labels[0] : el, String(i + 1), problem.has(el)));
    [...removed, ...unreachable].forEach(el => draw.box(el));

    const list = els => els.slice(0, 20).map(el => controlLabel(el));
    return {
      ok: true,
      count: seen.length,
      order: seen.slice(0, MAX_ROWS).map((el, i) => ({ n: i + 1, label: controlLabel(el), tag: el.tagName.toLowerCase(), tabindex: el.getAttribute('tabindex') })),
      positiveTabindex: { count: positive.length, items: list(positive) },
      removedFromTab: { count: removed.length, items: list(removed) },
      notKeyboardReachable: { count: unreachable.length, items: list(unreachable) },
      hiddenFocusable: { count: hiddenFocusable.length, items: list(hiddenFocusable) },
      jumps: jumps.slice(0, 20)
    };
  }

  // ---------------- 3. Text stress ----------------
  const STRESS_VALUES = [
    ['Hindi', 'परीक्षण उपयोगकर्ता श्रीमती अंजलि देशपांडे'],
    ['Accents', 'Ångström Zoë Núñez-Çelik Øster'],
    ['Chinese / Japanese / Korean', '测试用户 山田太郎 김철수'],
    ['Emoji', 'Test 😀👍🏽🇮🇳 user ✅'],
    ['Quotes and symbols', 'O\'Brien "Q&A" <b>bold</b> 100% \\ / ; --'],
    ['Right-to-left', 'مرحبا بالعالم שלום עולם'],
    ['Long text', null]
  ];
  const TEXT_TYPES = new Set(['', 'text', 'search']);

  /** The longest start of `text` that fits in `max` UTF-16 units without splitting a character. */
  function limitLength(text, max) {
    let out = '';
    for (const ch of text) { if (out.length + ch.length > max) break; out += ch; }
    return out;
  }

  /** Text boxes the stress fill uses: visible, editable plain text inputs and text areas. */
  function stressTargets() {
    return Array.from(doc.querySelectorAll('input, textarea')).filter(el => !isOurs(el) && visible(el) && !el.disabled && !el.readOnly
      && (el.tagName === 'TEXTAREA' || TEXT_TYPES.has((el.getAttribute('type') || '').toLowerCase())));
  }

  /** Fills each text box with a Unicode, symbol or very long sample and reports what the field did with it. */
  function stressFill() {
    const targets = stressTargets();
    if (!targets.length) return { ok: true, fields: [], note: 'No plain text boxes found on this page.' };
    const before = pageOverflow();
    const remembered = new Set(STATE.values.map(entry => entry.el));
    const fields = targets.slice(0, MAX_ROWS).map((el, index) => {
      if (!remembered.has(el)) STATE.values.push({ el, value: el.value });
      const [kind, sample] = STRESS_VALUES[index % STRESS_VALUES.length];
      const max = el.hasAttribute('maxlength') && Number(el.getAttribute('maxlength')) >= 0 ? Number(el.getAttribute('maxlength')) : null;
      const full = sample ?? `Long text ${'lorem ipsum dolor sit amet '.repeat(30)}`.slice(0, 600);
      // A person cannot type past maxlength, so the sample is shortened the same way (never inside an emoji).
      const value = max == null ? full : limitLength(full, max);
      writeValue(el, value);
      const now = el.value;
      return { label: controlLabel(el), kind, sent: value.length, kept: now.length, result: now === value ? 'kept' : 'changed', maxLength: max, limited: value.length < full.length };
    });
    return { ok: true, fields, overflowBefore: before, overflowAfter: pageOverflow() };
  }

  /** "Name" → "[Ňåmé ·····]": accented and ~40 % longer, like many translations. */
  const ACCENT = { a: 'á', e: 'é', i: 'í', o: 'ö', u: 'ü', c: 'ç', n: 'ñ', y: 'ý', A: 'Å', E: 'É', I: 'Í', O: 'Ö', U: 'Ü', C: 'Ç', N: 'Ñ', S: 'Š', Z: 'Ž' };
  const pseudo = text => {
    const core = text.trim();
    const padded = core.replace(/[a-zA-Z]/g, ch => ACCENT[ch] || ch);
    const extra = '·'.repeat(Math.max(1, Math.round(core.length * 0.4)));
    return text.replace(core, () => `[${padded} ${extra}]`);
  };

  /** Elements whose text no longer fits: cut off with overflow hidden / ellipsis, or spilling out of a fixed box. */
  function clippedElements() {
    const out = [];
    for (const el of doc.body ? doc.body.querySelectorAll('button, a, label, th, td, li, h1, h2, h3, h4, h5, h6, p, span, div, option, legend, summary') : []) {
      if (out.length >= 50) break;
      if (isOurs(el) || !visible(el) || !Array.from(el.childNodes).some(n => n.nodeType === 3 && n.nodeValue.trim())) continue;
      const s = root.getComputedStyle(el);
      const hides = /(hidden|clip)/.test(s.overflowX) || s.textOverflow === 'ellipsis';
      if (hides && el.scrollWidth > el.clientWidth + 1) out.push(el);
    }
    return out;
  }

  /** Makes every visible text on the page about 40 % longer with accented letters, then lists text that no longer fits. */
  function pseudoLocalize() {
    if (STATE.texts.length) return { ok: false, error: 'Page text is already lengthened. Click Restore page first.' };
    const before = pageOverflow();
    const walker = doc.createTreeWalker(doc.body || doc.documentElement, 4 /* NodeFilter.SHOW_TEXT */, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || !node.nodeValue.trim() || isOurs(parent) || parent.closest('script, style, noscript, textarea, code, pre, svg, [contenteditable]')) return 2; // FILTER_REJECT
        return 1;
      }
    });
    let node;
    while ((node = walker.nextNode()) && STATE.texts.length < 5000) {
      const changed = pseudo(node.nodeValue);
      STATE.texts.push({ node, original: node.nodeValue, changed });
      node.nodeValue = changed;
    }
    const clipped = clippedElements();
    const draw = overlay('text-stress');
    clipped.forEach(el => draw.box(el));
    return { ok: true, texts: STATE.texts.length, clipped: { count: clipped.length, items: clipped.slice(0, 20).map(el => clean(el.textContent).slice(0, 60)) }, overflowBefore: before, overflowAfter: pageOverflow() };
  }

  /** Switches the page to right-to-left (as for Arabic/Hebrew users), or back. */
  function toggleRtl() {
    const html = doc.documentElement;
    const before = pageOverflow();
    if (STATE.dir) {
      if (STATE.dir.had) html.setAttribute('dir', STATE.dir.value); else html.removeAttribute('dir');
      STATE.dir = null;
      return { ok: true, rtl: false, overflowBefore: before, overflowAfter: pageOverflow() };
    }
    STATE.dir = { had: html.hasAttribute('dir'), value: html.getAttribute('dir') };
    html.setAttribute('dir', 'rtl');
    return { ok: true, rtl: true, overflowBefore: before, overflowAfter: pageOverflow() };
  }

  /** Puts back every field value, text and direction the text-stress tools changed. */
  function restorePage() {
    let values = 0, texts = 0, skipped = 0;
    for (const { el, value } of STATE.values) {
      if (el.isConnected) { writeValue(el, value); values++; } else skipped++;
    }
    for (const entry of STATE.texts) {
      // Only text that still shows our version: the page may have re-drawn it since.
      if (entry.node.isConnected && entry.node.nodeValue === entry.changed) { entry.node.nodeValue = entry.original; texts++; }
    }
    const rtlWasOn = !!STATE.dir;
    if (STATE.dir) toggleRtl();
    STATE.values = []; STATE.texts = [];
    removeOverlay('text-stress');
    return { ok: true, values, texts, rtl: rtlWasOn, skipped };
  }

  /** What the text-stress tools changed and have not put back yet. */
  function stressStatus() {
    return { ok: true, values: STATE.values.length, texts: STATE.texts.length, rtl: !!STATE.dir };
  }

  // ---------------- 4. Fresh session (page side) ----------------
  /**
   * Clears what the page itself can reach: local and session storage, IndexedDB, Cache Storage and
   * cookies that scripts can see. HttpOnly cookies (often the login) need the browser (Chrome tool).
   */
  async function clearPageData() {
    const result = { localStorage: 0, sessionStorage: 0, indexedDB: 0, caches: 0, cookies: 0, errors: [] };
    for (const name of ['localStorage', 'sessionStorage']) {
      try { result[name] = root[name].length; root[name].clear(); } catch (e) { result.errors.push(`${name}: ${e.message}`); }
    }
    try {
      const dbs = typeof root.indexedDB?.databases === 'function' ? await root.indexedDB.databases() : [];
      await Promise.all(dbs.filter(db => db.name).map(db => new Promise(resolve => {
        const request = root.indexedDB.deleteDatabase(db.name);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
        setTimeout(resolve, 3000);
      })));
      result.indexedDB = dbs.length;
    } catch (e) { result.errors.push(`IndexedDB: ${e.message}`); }
    try {
      if (root.caches?.keys) {
        const keys = await root.caches.keys();
        await Promise.all(keys.map(key => root.caches.delete(key)));
        result.caches = keys.length;
      }
    } catch (e) { result.errors.push(`Cache Storage: ${e.message}`); }
    try {
      const names = doc.cookie.split(';').map(part => part.split('=')[0].trim()).filter(Boolean);
      const host = root.location.hostname;
      const domains = ['', host, ...host.split('.').map((_, i, parts) => parts.slice(i).join('.')).filter(d => d.includes('.')).map(d => `.${d}`)];
      const pathParts = root.location.pathname.split('/').filter(Boolean);
      const paths = ['/', ...pathParts.map((_, i) => `/${pathParts.slice(0, i + 1).join('/')}`)];
      for (const name of names) {
        for (const domain of domains) for (const path of paths) {
          doc.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${path}${domain ? `; domain=${domain}` : ''}`;
        }
      }
      result.cookies = names.length;
    } catch (e) { result.errors.push(`Cookies: ${e.message}`); }
    return { ok: true, ...result };
  }

  // ---------------- Selected-area screenshot ----------------
  /**
   * Lets the tester drag a box on the page. The box (in page pixels) goes to the background, which takes
   * the screenshot; Esc cancels. The overlay is removed and the page repainted before the capture.
   */
  function startAreaSelect() {
    removeOverlay('area');
    const host = doc.createElement('div');
    host.setAttribute('data-qa-kit-overlay', 'area');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;margin:0;padding:0;border:0;cursor:crosshair;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `<style>
      .shade{position:absolute;inset:0;background:rgba(15,18,30,.28)}
      .sel{position:absolute;display:none;border:2px solid #4f46e5;background:rgba(79,70,229,.08);box-shadow:0 0 0 9999px rgba(15,18,30,.38)}
      .size{position:absolute;right:0;bottom:-24px;padding:2px 6px;border-radius:4px;background:#1d2233;color:#fff;font:12px system-ui,sans-serif;white-space:nowrap}
      .hint{position:absolute;left:50%;top:16px;transform:translateX(-50%);padding:8px 14px;border-radius:8px;background:#1d2233;color:#fff;font:13px/1.4 system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25);pointer-events:none}
    </style><div class="shade"></div><div class="sel"><span class="size"></span></div><div class="hint">Drag to choose the area to capture · Esc to cancel</div>`;
    const shade = shadow.querySelector('.shade'), sel = shadow.querySelector('.sel'), size = shadow.querySelector('.size'), hint = shadow.querySelector('.hint');
    let start = null, box = null;
    const send = message => root.SFFAExt?.api?.sendRuntimeMessage?.(message, { timeoutMs: 120000 })?.catch?.(() => null);
    const finish = () => {
      root.removeEventListener('keydown', onKey, true);
      host.remove();
      delete STATE.overlays.area;
    };
    const onKey = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish();
      send({ type: 'SFFA_AREA_CAPTURE_CANCELLED' });
    };
    const rectFrom = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
    host.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      host.setPointerCapture?.(event.pointerId);
      start = { x: event.clientX, y: event.clientY };
      box = null;
      shade.style.display = 'none';
      hint.style.display = 'none';
    });
    host.addEventListener('pointermove', event => {
      if (!start) return;
      event.preventDefault();
      box = rectFrom(start, { x: event.clientX, y: event.clientY });
      Object.assign(sel.style, { display: 'block', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      size.textContent = `${Math.round(box.width)} × ${Math.round(box.height)}`;
    });
    host.addEventListener('pointerup', async event => {
      if (!start) return;
      event.preventDefault();
      event.stopPropagation();
      start = null;
      if (!box || box.width < 8 || box.height < 8) {
        sel.style.display = 'none';
        shade.style.display = '';
        hint.style.display = '';
        hint.textContent = 'Drag a larger box · Esc to cancel';
        return;
      }
      // The box on the screen; the background cuts it out of a screenshot of the window.
      const rect = { x: box.left, y: box.top, width: box.width, height: box.height, viewportWidth: root.innerWidth, viewportHeight: root.innerHeight };
      finish();
      // Let the page repaint without the overlay before the screenshot is taken.
      await new Promise(resolve => root.requestAnimationFrame(() => root.requestAnimationFrame(() => setTimeout(resolve, 60))));
      send({ type: 'SFFA_CAPTURE_AREA', rect });
    });
    host.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
    root.addEventListener('keydown', onKey, true);
    (doc.body || doc.documentElement).appendChild(host);
    STATE.overlays.area = host;
    return { ok: true, started: true };
  }

  /** Message entry point: { tool, action }. */
  async function run(tool, action) {
    switch (tool) {
      case 'fieldRules': return fieldRules();
      case 'tabOrder': return tabOrder(action !== 'hide');
      case 'textStress':
        if (action === 'fill') return stressFill();
        if (action === 'pseudo') return pseudoLocalize();
        if (action === 'rtl') return toggleRtl();
        if (action === 'restore') return restorePage();
        return stressStatus();
      case 'clearPageData': return clearPageData();
      case 'areaSelect': return startAreaSelect();
      default: return { ok: false, error: `Unknown page tool: ${tool}` };
    }
  }

  root.SFFAPageTools = { run, fieldRules, tabOrder, stressFill, pseudoLocalize, toggleRtl, restorePage, stressStatus, clearPageData, startAreaSelect };
})(window);
