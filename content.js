'use strict';

(() => {
  // The side panel may inject this file again. Do nothing if a live copy is already here.
  try {
    if (window.__waGroupCsv && window.__waGroupCsv.alive()) return;
  } catch (_) { /* old copy from before an extension reload: replace it */ }
  window.__waGroupCsv = { alive: () => Boolean(chrome.runtime && chrome.runtime.id) };

  // ---------- Selectors (first match wins, the winner is logged) ----------
  const SEL = {
    title: [
      '#main header [data-testid="conversation-info-header-chat-title"]',
      '#main header span[dir="auto"][title]',
      '#main header span[title]',
      '#main header span[dir="auto"]',
      '#main header h1, #main header h2'
    ],
    panel: [
      '[data-testid="group-info-drawer-body"]',
      '[data-testid="chat-info-drawer"]',
      '[data-testid="drawer-right"]',
      '[data-testid="panel-right"]',
      '[data-testid^="contact-info"]',
      '[data-testid^="business-info"]'
    ],
    dialog: ['[role="dialog"]', '[aria-modal="true"]', '[data-animate-modal-popup="true"]', '[data-testid="popup-contents"]'],
    row: [
      '[role="listitem"]',
      '[data-testid="cell-frame-container"]',
      '[data-testid^="list-item"]',
      '[role="row"]',
      '[role="gridcell"]',
      '[role="option"]'
    ],
    menu: ['[role="menu"]', '[data-testid="contextmenu"]', '[data-testid="context-menu"]']
  };

  // ---------- Text patterns (English, plus Bangla where WhatsApp has it) ----------
  const RE = {
    phone: /^\+\d[\d\s().-]{6,22}\d$/,
    localPhone: /^(?:88)?01[3-9]\d{2}[\s-]?\d{3}[\s-]?\d{3}$/, // Bangladeshi number without the +880
    phoneLabel: /^(phone( number)?|mobile|ফোন( নম্বর)?)$/i,
    count: /(?:^|[\s·•])([\d০-৯][\d০-৯,.]*)\s*(?:members?|participants?|জন সদস্য|সদস্য)(?![\p{L}])/iu,
    groupInfo: /^(group info|গ্রুপের তথ্য|গ্রুপ তথ্য)$/i,
    profile: /^(contact info|business info|profile info|profile|যোগাযোগের তথ্য)$/i,
    viewAll: /^(view|see|show) all\b|^সব(গুলো)? দেখুন/i,
    viewItem: /^(view\b(?! (once|status|channel|all|photo|update|stor))|contact info$|business info$|profile info$)/i,
    username: /^@\S{2,}$/,
    admin: /^(group admin|group owner|community admin|community owner|গ্রুপ অ্যাডমিন)$/i,
    adminShort: /^(admin|owner|অ্যাডমিন)$/i,
    you: /^(you|আপনি)$|\((you|আপনি)\)$/i,
    notMember: /^(add members?|add participants?|invite (to group )?via link|invite to group.*|view past (members|participants).*|past (members|participants)|pending (requests|participants|members).*|search members|(view|see|show) all\b.*|exit group|report group|clear chat|delete group|add to favou?rites|remove from favou?rites|add to list|starred messages|notification settings|mute notifications|encryption|disappearing messages|advanced chat privacy|group permissions|group settings|media, links and docs|chat lock|export chat)$/i,
    contactStatus: /^(online|typing.*|last seen .*|business account|click here for contact info|tap here for contact info)$/i,
    groupHint: /click here for group info|tap here for group info|select for group info/i,
    backIcon: /(^|-)(arrow-)?back(-|$)/i,
    closeIcon: /^(x|close|ic-close|x-alt|x-viewer)(-refreshed)?$/i,
    downIcon: /down|chevron/i
  };

  // ---------- Pace and limits ----------
  // Every wait is drawn at random from one of these ranges, in milliseconds.
  const PACE = {
    micro: [400, 900],     // between small actions
    read: [1200, 2800],    // looking at something
    open: [1800, 3500],    // after opening a profile
    scroll: [900, 2200],   // between scroll steps
    hover: [80, 200],      // pointer on a button before the click
    rest: [6000, 14000]    // long pause after a batch of profiles
  };
  const REST_AFTER = [15, 25];        // profiles between long pauses
  const CLICK_GAP = 800;              // never two clicks closer than this
  const QUERY_GAP = 250;              // at most 4 page searches per second while collecting
  const LIMITS = { members: 300, profiles: 120, minutes: 45 };
  const INACTIVE_AFTER = 60000;       // lost focus for this long: pause
  const HELP_WAIT = 180000;           // how long to wait for the person to open the list by hand
  const LOG_MAX = 500;
  const NAME_ONLY_MAX = 0.05;         // more name-only rows than this: Partial, not Done

  // ---------- State ----------
  const fresh = () => ({
    running: false, stop: false, runChat: '', endChat: '', phase: '', paused: false, waiting: false,
    outcome: '', reason: '', missing: '', danger: false, filename: '', rows: 0, noNumber: 0, check: null,
    expected: 0, added: 0, scanned: false, lookupDone: 0, lookupTotal: 0, lookupMs: 0, opened: 0, nextRest: 0,
    checkProfiles: true, unchecked: 0, useMenu: true, badRow: false, missedLookup: false, blank: 0,
    records: [], junk: new Set(), listRoot: null, titleEl: null,
    human: [], tech: [], humanCut: 0, techCut: 0, once: new Set(),
    began: Date.now(), pausedMs: 0, lastActive: Date.now(), panelFocus: 0, lastHealth: 0, lastClick: 0,
    pointer: { x: innerWidth / 2, y: innerHeight / 2 }, queries: 0, delay: 0,
    slow: true, steps: 0, bias: 0.7 + Math.random() * 0.8 // each run leans faster or slower inside the ranges
  });
  let S = fresh();
  let logSeq = 0;

  // Records from a run that ended early, per group, so Retry carries on. Memory only, gone when the tab reloads.
  const unfinished = new Map();

  class Stopped extends Error {}
  class Halt extends Error {}          // a clear reason to end early but keep what we have
  class NoList extends Halt {}
  class Cap extends Halt {}            // one of LIMITS was reached
  class Danger extends Halt {}         // WhatsApp is warning, logging out or showing an error

  // ---------- Two logs ----------
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  function push(kind, line) {
    S[kind].push(line);
    if (S[kind].length > LOG_MAX) { S[kind].shift(); S[`${kind}Cut`]++; }
    logSeq++;
  }
  // Plain words for the person using it.
  function human(text) {
    push('human', `${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}, ${text}`);
  }
  // For debugging. Selectors, counts and timings only. Never put names or numbers in it.
  function tech(action, data = {}, module = 'content') {
    const d = new Date();
    const time = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
    const all = S.delay ? { ...data, delay: `${Math.round(S.delay)}ms` } : data;
    S.delay = 0;
    const rest = Object.entries(all).map(([k, v]) => ` ${k}=${typeof v === 'string' && /\s/.test(v) ? JSON.stringify(v) : v}`).join('');
    push('tech', `${time} [${module}] ${action}${rest}`);
  }
  function techOnce(key, action, data) {
    if (S.once.has(key)) return;
    S.once.add(key);
    tech(action, data);
  }
  // Which selector matched, and whether it was the first choice or a fallback.
  const matched = (what, selector, rank) =>
    techOnce(`match:${what}:${selector}`, 'match', { what, selector, fallback: rank === 0 ? 'no' : `yes,${rank < 0 ? 'text' : rank}` });

  // ---------- Small helpers ----------
  const clean = (t) => String(t || '')
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const digits = (t) => t.replace(/\D/g, '');
  // One format for every number: + and digits only, for example +8801XXXXXXXXX.
  function normalize(t) {
    const d = digits(t || '');
    if (!d) return '';
    if (/^01[3-9]\d{8}$/.test(d)) return `+88${d}`;
    return `+${d.replace(/^00/, '')}`;
  }
  const toNumber = (t) => Number(
    t.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d)).replace(/[,.]/g, '')
  ) || 0;
  const visible = (el) => {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0;
  };
  const q = (sel, root = document) => {
    S.queries++;
    try { return [...root.querySelectorAll(sel)]; } catch (_) { return []; }
  };

  // ---------- Pace engine ----------
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  function pick([min, max]) {
    let u = Math.random() ** S.bias;
    if (S.slow) u = 0.66 + 0.34 * u; // slow start: only the slowest third of the range
    return min + u * (max - min);
  }
  const between = (min, max) => min + Math.random() * (max - min);
  const pace = (kind) => sleep(pick(PACE[kind]));

  // Every wait passes through here, so the stop button, the time cap, the tab check and the
  // warning check all work at any moment of a run.
  async function sleep(ms) {
    S.delay += ms;
    const end = Date.now() + ms;
    do {
      if (S.stop) throw new Stopped();
      await wait(Math.max(0, Math.min(200, end - Date.now())));
      if (!S.running) return;
      await stayActive();
      if (Date.now() - S.began - S.pausedMs > LIMITS.minutes * 60000) {
        throw new Cap(`Reached the limit of ${LIMITS.minutes} minutes for one run.`);
      }
      if (Date.now() - S.lastHealth > 2500) checkHealth();
    } while (Date.now() < end);
  }

  // Timed checks, never a tight loop.
  async function until(fn, ms, every = 400) {
    const end = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  }

  // Active means the WhatsApp page or this extension's panel has the focus.
  const isActive = () => !document.hidden && (document.hasFocus() || Date.now() - S.panelFocus < 3000);

  async function stayActive() {
    if (isActive()) { S.lastActive = Date.now(); return; }
    // A hidden tab stops drawing rows, so pause at once. Lost focus gets a minute.
    if (!document.hidden && Date.now() - S.lastActive < INACTIVE_AFTER) return;
    const from = Date.now();
    S.paused = true;
    human('Paused, tab not active');
    tech('pause', { hidden: document.hidden });
    while (!isActive()) {
      if (S.stop) throw new Stopped();
      await wait(500);
    }
    S.paused = false;
    S.pausedMs += Date.now() - from;
    S.lastActive = Date.now();
    human('Tab is active again, continuing');
    tech('resume', { paused_ms: Date.now() - from });
    await wait(pick(PACE.read));
  }

  // ---------- Warning signs ----------
  const ALERTS = '[role="alert"], [role="alertdialog"], [role="dialog"], [aria-modal="true"], [data-testid*="toast"], [data-testid*="banner"]';
  const QR = 'canvas[aria-label*="scan" i], [data-testid*="qrcode"], [data-testid="link-device-qr-code"]';
  const WARN = /unusual activity|suspicious|(account|you).{0,40}(restricted|banned|blocked|at risk|under review)|temporarily (restricted|banned|blocked|unavailable)|violat|terms of service|spam|automated|unofficial|not allowed to use whatsapp|phone number.{0,20}shared|captcha|security check|verify (that )?(you|your)/i;
  const LOGOUT = /logged out|log in to whatsapp|link (a|with) (device|phone)|use here|open in another window/i;
  const TROUBLE = /something went wrong|an error|error occurred|couldn.t|could not|failed|try again|no internet|not connected/i;

  function checkHealth() {
    S.lastHealth = Date.now();
    if (!navigator.onLine) throw new Danger('The internet connection dropped.');
    for (const el of q(`${ALERTS}, ${QR}`)) {
      if (!visible(el)) continue;
      if (el.matches(QR)) stopFor('logout', 'WhatsApp is showing the login screen.');
      if (S.listRoot && el.contains(S.listRoot)) continue;
      const text = clean(el.textContent);
      // Long boxes are lists or profiles. Messages and member details are not warnings.
      if (!text || text.length > 600 || el.closest('[data-id]') || el.querySelector('[role="listitem"]')) continue;
      if (RE.profile.test(cells(el).map((c) => c.text).find((t) => RE.profile.test(t)) || '')) continue;
      if (WARN.test(text)) stopFor('warning', 'WhatsApp showed a warning or a notice about your account.');
      if (LOGOUT.test(text)) stopFor('logout', 'WhatsApp logged out or was opened somewhere else.');
      if (TROUBLE.test(text)) stopFor('error dialog', 'WhatsApp showed an error message.');
    }
  }
  function stopFor(kind, reason) {
    tech('stop_condition', { kind });
    const e = new Danger(reason);
    e.kind = kind;
    throw e;
  }

  // ---------- Pointer ----------
  function mouse(target, type, x, y, extra = {}) {
    const o = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, ...extra };
    target.dispatchEvent(type.startsWith('pointer')
      ? new PointerEvent(type, { ...o, pointerId: 1, pointerType: 'mouse', isPrimary: true })
      : new MouseEvent(type, o));
  }

  // Moves to a point near the middle of the element, in a few steps.
  async function hover(el) {
    const b = el.getBoundingClientRect();
    const x = b.left + b.width * between(0.35, 0.65);
    const y = b.top + b.height * between(0.35, 0.65);
    const from = S.pointer;
    const steps = 3 + Math.floor(Math.random() * 3);
    for (let i = 1; i < steps; i++) {
      const px = from.x + ((x - from.x) * i) / steps + between(-4, 4);
      const py = from.y + ((y - from.y) * i) / steps + between(-4, 4);
      const under = document.elementFromPoint(px, py);
      if (under) mouse(under, 'mousemove', px, py);
      await sleep(between(25, 70));
    }
    const at = document.elementFromPoint(x, y);
    const target = at && el.contains(at) ? at : el;
    mouse(target, 'pointerover', x, y);
    mouse(target, 'mouseover', x, y);
    mouse(target, 'mousemove', x, y);
    S.pointer = { x, y };
    return { target, x, y };
  }

  // One click at a time, and never two within CLICK_GAP.
  async function clickGap() {
    const need = S.lastClick + CLICK_GAP + Math.random() * 500 - Date.now();
    if (need > 0) await sleep(need);
  }

  // Every click in this extension goes through here, and it is only called for:
  // chat header, "Group info", "View all", a member's menu arrow, a "View ..." menu item, a member row, back, close.
  // A member row is clicked only when its menu offers no "View" item. If that opens a chat, lookups stop at once.
  async function click(el, what) {
    await clickGap();
    const { target, x, y } = await hover(el);
    await sleep(pick(PACE.hover));
    mouse(target, 'pointerdown', x, y, { button: 0, buttons: 1, detail: 1 });
    mouse(target, 'mousedown', x, y, { button: 0, buttons: 1, detail: 1 });
    await wait(between(45, 110));
    mouse(target, 'pointerup', x, y, { button: 0, detail: 1 });
    mouse(target, 'mouseup', x, y, { button: 0, detail: 1 });
    mouse(target, 'click', x, y, { button: 0, detail: 1 });
    S.lastClick = Date.now();
    tech('click', { what: what.replace(/ /g, '_') });
  }

  // Scrolls a distance in uneven pieces.
  async function glide(sc, distance) {
    const n = 4 + Math.floor(Math.random() * 5);
    const parts = Array.from({ length: n }, () => between(0.6, 1.4));
    const sum = parts.reduce((a, b) => a + b, 0);
    for (const part of parts) {
      sc.scrollTop += (distance * part) / sum;
      await sleep(between(35, 110));
    }
  }
  const atEnd = (sc) => !sc || sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;

  async function scrollStep(sc) {
    const size = between(0.6, 0.85);
    await glide(sc, sc.clientHeight * size);
    let back = 0;
    if (!atEnd(sc) && Math.random() < 0.18) {
      await pace('micro');
      back = between(0.05, 0.1);
      await glide(sc, -sc.clientHeight * back);
    }
    tech('scroll', { step: `${Math.round(size * 100)}%`, back: `${Math.round(back * 100)}%`, scroll: `${Math.round(sc.scrollTop)}/${sc.scrollHeight}` });
  }

  // Returns to a known place in the list, one view at a time.
  async function travel(sc, to) {
    const goal = Math.max(0, Math.min(sc.scrollHeight - sc.clientHeight, to));
    for (let i = 0; i < 400; i++) {
      const left = goal - sc.scrollTop;
      if (Math.abs(left) <= sc.clientHeight * 0.85) { await glide(sc, left); break; }
      await glide(sc, Math.sign(left) * sc.clientHeight * between(0.6, 0.85));
      await pace('micro');
    }
    tech('travel', { scroll: `${Math.round(sc.scrollTop)}/${sc.scrollHeight}` });
  }

  const clickable = (el) => el.closest('button, [role="button"]') || el;

  // ---------- Reading text ----------
  const isEmoji = (n) => n.nodeType === 1 && n.tagName === 'IMG' && n.alt &&
    (n.hasAttribute('data-plain-text') || /emoji/i.test(n.className));

  function textOf(el) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (isEmoji(n)) out += n.alt;
      else if (n.nodeType === 1 && !/^(svg|style|script)$/i.test(n.tagName)) n.childNodes.forEach(walk);
    };
    walk(el);
    return clean(out);
  }

  // Top-most elements that hold text directly, in reading order. SVG titles are
  // skipped because WhatsApp puts icon names in them.
  function cells(root) {
    const out = [];
    const walk = (el) => {
      if (/^(svg|style|script)$/i.test(el.tagName)) return;
      const direct = [...el.childNodes].some((n) => (n.nodeType === 3 && clean(n.nodeValue)) || isEmoji(n));
      if (direct) {
        const text = textOf(el);
        if (text) out.push({ el, text });
        return;
      }
      [...el.children].forEach(walk);
    };
    walk(root);
    return out;
  }

  // ---------- Open chat ----------
  function chatTitle() {
    // Reuse the element already found, so checking the chat costs no page search.
    if (S.titleEl && S.titleEl.isConnected && visible(S.titleEl)) {
      const text = textOf(S.titleEl);
      if (text) return { el: S.titleEl, text };
    }
    for (let i = 0; i < SEL.title.length; i++) {
      const el = q(SEL.title[i]).find((e) => visible(e) && textOf(e));
      if (el) {
        if (S.running) matched('chat_title', SEL.title[i], i);
        S.titleEl = el;
        return { el, text: textOf(el) };
      }
    }
    // Structure fallback: first text in a header that shares a parent with the message box.
    const box = q('footer [contenteditable="true"]')[0];
    for (let p = box; p; p = p.parentElement) {
      const head = p.querySelector('header');
      const c = head && visible(head) && cells(head)[0];
      if (c) {
        if (S.running) matched('chat_title', 'header above message box', -1);
        return c;
      }
    }
    return null;
  }

  // In a narrow window the group info panel covers the chat, so read the name from the panel instead.
  function openChat() {
    const t = chatTitle();
    if (t) return t;
    const p = groupPanel();
    if (!p) return null;
    const cs = cells(p.el);
    let i = cs.findIndex((c) => c.text.length < 60 && RE.count.test(c.text)) - 1;
    while (i >= 0 && /^(group|community|গ্রুপ)?\s*[·•]?$/i.test(cs[i].text)) i--;
    return i >= 0 && !RE.groupInfo.test(cs[i].text) ? { el: null, text: cs[i].text } : null;
  }

  function chatKind(title) {
    if (!title) return 'none';
    if (!title.el || groupPanel()) return 'group';
    const ids = q('#main [data-id]').map((e) => e.getAttribute('data-id'));
    if (ids.some((id) => /@g\.us/.test(id))) return 'group';
    if (ids.some((id) => /^(true|false)_[^_]*@(c\.us|s\.whatsapp\.net|lid|newsletter|broadcast)/.test(id))) return 'not-group';

    const header = title.el.closest('header');
    if (!header) return 'unknown';
    if (header.querySelector('[data-icon*="default-group"], [data-testid*="default-group"]')) return 'group';
    if (header.querySelector('[data-icon*="default-contact"], [data-icon*="default-user"]')) return 'not-group';
    const subs = cells(header).filter((c) => c.el !== title.el && !title.el.contains(c.el)).map((c) => c.text);
    if (subs.some((t) => RE.groupHint.test(t))) return 'group';
    if (subs.some((t) => RE.contactStatus.test(t))) return 'not-group';
    if (subs.some((t) => t.split(/,\s/).length >= 2)) return 'group'; // "Karim, Rahim, You"
    return 'unknown';
  }

  function assertSameChat() {
    const t = chatTitle();
    if (t && t.text !== S.runChat) throw new Halt('The open chat changed during the export.');
  }

  // ---------- Group info panel ----------
  const outsideChat = (el) => !el.closest('#main, #side, #pane-side');

  // Climb from a text to the tall panel around it, never as far as the chat or the chat list.
  function tallBox(el) {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.querySelector('#main, #side, #pane-side, footer [contenteditable="true"], [data-id]')) return null;
      if (p.getBoundingClientRect().height > innerHeight * 0.5) return p;
    }
    return null;
  }

  // Short texts on the page outside the chat list, the messages and the chat header.
  function looseTexts() {
    return cells(document.body).filter((c) => c.text.length < 60 && visible(c.el) &&
      !c.el.closest('#side, #pane-side, #main header, [data-id], [role="row"], [role="application"]'));
  }

  function panels() {
    const found = [];
    for (const sel of SEL.panel) {
      for (const el of q(sel)) if (visible(el) && outsideChat(el)) found.push({ el, sel });
    }
    const useful = (p) => cells(p.el).some((c) =>
      RE.groupInfo.test(c.text) || RE.profile.test(c.text) || (c.text.length < 60 && RE.count.test(c.text)));
    if (found.some(useful)) return found;
    for (const c of looseTexts()) {
      if (!RE.groupInfo.test(c.text) && !RE.profile.test(c.text) && !RE.count.test(c.text)) continue;
      const el = tallBox(c.el);
      if (el && !found.some((f) => f.el === el)) found.push({ el, sel: 'FALLBACK heading text + tall container' });
    }
    return found;
  }

  // The members heading is the last "N members" text in the panel.
  function membersHeading(root) {
    const hits = cells(root).filter((c) => c.text.length < 60 && RE.count.test(c.text));
    const c = hits[hits.length - 1];
    return c ? { el: c.el, count: toNumber(c.text.match(RE.count)[1]) } : null;
  }

  function groupPanel() {
    for (const p of panels()) {
      const head = membersHeading(p.el);
      if (head) {
        matched('group_info_panel', p.sel, SEL.panel.indexOf(p.sel));
        return { el: p.el, head };
      }
    }
    return null;
  }

  function viewAllButton(panel) {
    const top = panel.head.el.getBoundingClientRect().top;
    const c = cells(panel.el).filter((x) =>
      RE.viewAll.test(x.text) && x.el.getBoundingClientRect().top >= top - 2);
    const best = c.find((x) => /\d|[০-৯]|member|participant/i.test(x.text)) || c[0];
    return best ? clickable(best.el) : null;
  }

  // ---------- Member rows ----------
  // Alphabet headings ("S", "#", "~", blank) share the list with the members.
  function isHeading(el, cs = cells(el)) {
    return cs.some((c) => c.el.closest('[data-testid="section-header"]')) ||
      (cs.length > 0 && cs.every((c) => [...c.text].length <= 1));
  }

  // WhatsApp's own id for a row, when it has one.
  function rowKey(row, inner) {
    const holder = inner.closest('[data-id]');
    return holder && row.contains(holder) ? holder.getAttribute('data-id') : '';
  }

  // One participant is one row container. Everything inside it becomes one record.
  function parseRow(el) {
    const cs = cells(el);
    if (!cs.length) return null;
    if (isHeading(el, cs)) return null;
    // "~" sometimes sits in its own span before the push name.
    const parts = [];
    for (let i = 0; i < cs.length; i++) {
      if (cs[i].text === '~' && cs[i + 1]) parts.push({ el: cs[i + 1].el, text: '~' + cs[++i].text });
      else parts.push(cs[i]);
    }
    // An avatar initial ("A") can come before the name.
    while (parts.length > 1 && [...parts[0].text].length <= 1 && !parts[0].el.hasAttribute('title')) parts.shift();
    const title = parts[0].text;
    if (RE.notMember.test(title)) return null;

    const push = parts.find((p) => /^~\s*\S/.test(p.text));
    const phoneCell = parts.find((p) => RE.phone.test(p.text));
    const masked = /^\+?[\d\s()-]*[•∙·*]{2,}[\d\s()•∙·*-]*$/.test(title);
    const titleIsPhone = RE.phone.test(title);
    const isUser = RE.username.test(title);
    const saved = !titleIsPhone && !masked && !isUser && !title.startsWith('~');

    let name = '';
    if (saved) name = title;
    else if (push) name = push.text.replace(/^~\s*/, '');

    const isAdmin = parts.slice(1).some((p) =>
      RE.admin.test(p.text) || (RE.adminShort.test(p.text) && !p.el.hasAttribute('title')));

    const user = parts.find((p) => RE.username.test(p.text));
    return {
      name,
      username: user ? user.text : '',
      key: rowKey(el, cs[0].el),
      phone: phoneCell && !saved ? normalize(phoneCell.text) : '',
      // For a saved contact, a number in the row could be their "About" text. Confirm it in the profile.
      maybePhone: phoneCell && saved ? normalize(phoneCell.text) : '',
      isAdmin,
      saved,
      isYou: RE.you.test(title)
    };
  }

  function rowsIn(root, minTop, only) {
    let best = { rows: [], sel: '', headings: [] };
    const consider = (els, sel) => {
      const ok = els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.height >= 30 && r.height <= 200 && r.width > 100 && r.top >= minTop &&
          !els.some((o) => o !== el && o.contains(el)) && cells(el).length > 0;
      }).filter((el) => {
        try { return parseRow(el); } catch (_) { return true; }
      });
      if (ok.length > best.rows.length) best = { rows: ok, sel, headings: els.filter((el) => visible(el) && isHeading(el)) };
    };
    for (const sel of only ? [only] : SEL.row) consider(q(sel, root), sel);
    if (!best.rows.length && !only) {
      // Structure fallback: virtualized rows are absolutely placed with translateY.
      consider(q('div[style*="translateY"]', root), 'FALLBACK translateY rows');
    }
    return best;
  }

  function scrollerOf(el, stopAt) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (p.scrollHeight > p.clientHeight + 4 && /(auto|scroll|overlay)/.test(getComputedStyle(p).overflowY)) return p;
      if (p === stopAt) break;
    }
    return null;
  }

  // The full list: the "View all" dialog if there is one, else the members section of the panel.
  function memberList() {
    for (const sel of SEL.dialog) {
      for (const d of q(sel).reverse()) {
        if (!visible(d) || cells(d).some((c) => RE.profile.test(c.text))) continue;
        const r = rowsIn(d, -Infinity);
        if (d === openProfile()) continue;
        if (r.rows.length) {
          const h = !S.expected && membersHeading(d);
          if (h) S.expected = h.count;
          matched('member_list', sel, SEL.dialog.indexOf(sel));
          matched('member_row', r.sel, SEL.row.indexOf(r.sel));
          S.listRoot = d;
          return { kind: 'dialog', sel: r.sel, root: d, rows: r.rows, headings: r.headings, scroller: scrollerOf(r.rows[0], d) };
        }
      }
    }
    const p = groupPanel();
    if (!p || viewAllButton(p)) return null;
    // Smallest container around the heading that also holds rows.
    for (let box = p.head.el.parentElement; box; box = box.parentElement) {
      const r = rowsIn(box, p.head.el.getBoundingClientRect().top);
      if (r.rows.length) {
        matched('member_list', 'group info panel below the members heading', 0);
        matched('member_row', r.sel, SEL.row.indexOf(r.sel));
        S.listRoot = box;
        return { kind: 'panel', sel: r.sel, root: box, anchor: p.head.el, rows: r.rows, headings: r.headings, scroller: scrollerOf(r.rows[0], document.body) };
      }
      if (box === p.el) break;
    }
    return null;
  }

  // While collecting, look again only inside the list already found: one page search.
  function sameList(list) {
    if (!list || !list.root.isConnected || !visible(list.root) || !SEL.row.includes(list.sel)) return memberList();
    if (list.scroller && !list.scroller.isConnected) return memberList();
    const top = list.anchor ? list.anchor.getBoundingClientRect().top : -Infinity;
    const got = rowsIn(list.root, top, list.sel);
    return got.rows.length ? { ...list, rows: got.rows, headings: got.headings } : memberList();
  }

  // Row position that does not change while scrolling.
  function posOf(row, list) {
    const top = row.getBoundingClientRect().top;
    if (list.anchor) return top - list.anchor.getBoundingClientRect().top;
    if (list.scroller) return top - list.scroller.getBoundingClientRect().top + list.scroller.scrollTop;
    return top - list.root.getBoundingClientRect().top;
  }

  // ---------- Getting to the list ----------
  function iconButton(root, re, label) {
    for (const i of q('[data-icon], [data-testid]', root)) {
      const n = i.getAttribute('data-icon') || i.getAttribute('data-testid');
      if (re.test(n) && visible(i)) return clickable(i);
    }
    return q('[aria-label]', root).find((e) => label.test(clean(e.getAttribute('aria-label'))) && visible(e)) || null;
  }

  function openProfile() {
    const surfaces = [];
    for (const sel of SEL.dialog) for (const el of q(sel).reverse()) if (visible(el)) surfaces.push(el);
    for (const p of panels()) surfaces.push(p.el);
    return surfaces.find((el) => {
      const cs = cells(el);
      if (cs.some((c) => RE.profile.test(c.text))) return true;
      if (cs.some((c) => RE.groupInfo.test(c.text) || (c.text.length < 60 && RE.count.test(c.text)))) return false;
      // A profile without the usual heading: shows a number or username, and is not a list of members.
      return rowsIn(el, -Infinity).rows.length < 2 && cs.some((c) => RE.phone.test(c.text) || RE.username.test(c.text));
    }) || null;
  }

  async function leaveProfile() {
    const p = openProfile();
    if (!p) return;
    const back = iconButton(p, RE.backIcon, /^back$/i);
    const btn = back || iconButton(p, RE.closeIcon, /^close$/i);
    if (!btn) throw new Halt('Could not find the back button in a member profile.');
    await click(btn, back ? 'back' : 'close');
    await until(() => openProfile() !== p || !p.isConnected, 4000);
    await pace('micro');
  }

  const outsideCount = () => q('body *').filter((e) => !e.closest('#main, #side, svg')).length;

  // Tries one way at a time to open group info, and checks after each one.
  async function openGroupInfo() {
    const header = () => { const t = chatTitle(); return t && t.el.closest('header'); };
    const ways = [
      ['group name', () => { const t = chatTitle(); return t && t.el; }],
      ['group name button', () => { const t = chatTitle(); return t && t.el.closest('[role="button"], button'); }],
      ['group picture', () => { const h = header(); return h && h.querySelector('[data-icon*="default-group"], img'); }]
    ];
    for (const [name, find] of ways) {
      const el = find();
      if (!el) continue;
      const before = outsideCount();
      await click(el, name);
      if (await until(groupPanel, 4000)) { tech('group_info_open', { by: name }); return true; }
      tech('group_info_failed', { by: name });
      // Something opened that is not recognised. A second click could close it, so stop here.
      if (Math.abs(outsideCount() - before) > 15) { tech('unknown_panel_opened'); return false; }
    }
    // Last way: the three-dot menu, "Group info" item.
    const h = header();
    const more = h && iconButton(h, /(^|-)(more|menu)(-|$)/i, /^(menu|more|more options)$/i);
    if (more) {
      await click(more, 'chat menu');
      const menu = await until(menuOpen, 2000);
      const item = menu && cells(menu).find((c) => RE.groupInfo.test(c.text));
      if (item) {
        await pace('micro');
        await click(item.el.closest('[role="menuitem"], li, button, [role="button"]') || item.el, 'group info item');
        if (await until(groupPanel, 4000)) { tech('group_info_open', { by: 'chat menu' }); return true; }
      }
      await closeMenu();
      tech('group_info_failed', { by: 'chat menu' });
    }
    return false;
  }

  async function autoOpenList() {
    for (let attempt = 0; attempt < 3; attempt++) {
      assertSameChat();
      const ready = memberList();
      if (ready) return ready;
      if (openProfile()) { await leaveProfile(); continue; }

      if (!groupPanel()) {
        if (!await openGroupInfo()) return null;
        await pace('read');
      }
      const panel = groupPanel();
      if (!panel) continue;
      if (panel.head.count) S.expected = panel.head.count;

      // The member section may load only after scrolling the panel down.
      const ready2 = () => {
        const p = groupPanel();
        return memberList() || (p && viewAllButton(p) && 'button');
      };
      let list = await until(ready2, 2500);
      for (let i = 0; !list && i < 6; i++) {
        const p = groupPanel();
        const sc = p && scrollerOf(p.head.el, document.body);
        if (!sc) break;
        await scrollStep(sc);
        await pace('scroll');
        list = ready2();
      }
      if (list === 'button') {
        const p = groupPanel();
        const btn = p && viewAllButton(p);
        if (!btn) continue;
        await click(btn, 'view all');
        list = await until(memberList, 6000);
        await pace('read');
      }
      if (list && list !== 'button') return memberList() || list;
    }
    return null;
  }

  // If nothing works, ask the person to open the list, then carry on by itself.
  async function ensureList(mayAsk) {
    const list = await autoOpenList();
    if (list || !mayAsk) return list;
    diagnose();
    human('Could not open the member list alone. Please click the group name, then View all');
    tech('wait_for_person');
    S.waiting = true;
    try {
      const byHand = await until(() => { assertSameChat(); return memberList(); }, HELP_WAIT, 1500);
      if (!byHand) return null;
      human('Thanks, the member list is open now');
      tech('list_opened_by_person');
      const p = groupPanel();
      if (p && p.head.count) S.expected = p.head.count;
      await pace('read');
      return memberList();
    } finally {
      S.waiting = false;
    }
  }

  // Page structure for bug reports. Tags, roles and test ids only, never page text.
  function diagnose() {
    const tag = (e) => {
      const a = ['id', 'role', 'data-testid'].filter((n) => /^[a-z][a-z_-]*$/i.test(e.getAttribute(n) || ''))
        .map((n) => `${n}=${e.getAttribute(n)}`).join(' ');
      return e.tagName.toLowerCase() + (a ? `[${a}]` : '');
    };
    const path = (e) => {
      const out = [];
      for (let p = e; p && p !== document.body && out.length < 9; p = p.parentElement) out.unshift(tag(p));
      return out.join(' > ');
    };
    const main = document.querySelector('#main');
    tech('page_shape', { window: `${innerWidth}x${innerHeight}`, chat_width: main ? Math.round(main.getBoundingClientRect().width) : 'none' });
    const hits = looseTexts().filter((c) => RE.groupInfo.test(c.text) || RE.count.test(c.text) || RE.viewAll.test(c.text));
    hits.slice(0, 6).forEach((c) => tech('found_text', { kind: RE.groupInfo.test(c.text) ? 'info_heading' : RE.viewAll.test(c.text) ? 'view_all' : 'member_count', path: path(c.el) }));
    if (!hits.length) tech('found_text', { kind: 'none' });
    const ids = [...new Set(q('[data-testid]').filter((e) => !e.closest('#side, #pane-side, [data-id]'))
      .map((e) => e.getAttribute('data-testid')).filter((t) => /^[a-z][a-z_-]*$/i.test(t)))];
    tech('test_ids', { ids: ids.slice(0, 60).join(',') || 'none' });
  }

  // ---------- Collecting ----------
  function merge(into, from) {
    if (!into.name && from.name) into.name = from.name;
    if (!into.key && from.key) into.key = from.key;
    if (!into.phone && from.phone) into.phone = from.phone;
    if (!into.maybePhone && from.maybePhone) into.maybePhone = from.maybePhone;
    into.isAdmin = into.isAdmin || from.isAdmin;
    into.isYou = into.isYou || from.isYou;
    into.saved = into.saved || from.saved;
    if (!into.username && from.username) into.username = from.username;
  }

  function collect(list) {
    let added = 0;
    for (const h of list.headings) S.junk.add(Math.round(posOf(h, list) / 20));
    for (const row of list.rows) {
      try {
        const r = parseRow(row);
        if (!r) continue;
        r.pos = posOf(row, list);
        const d = digits(r.phone);
        const fits = (x) => (x.name === r.name || !x.name || !r.name) && (!x.phone || !d) && (!x.username || !r.username);
        const near = (x) => Math.abs(x.pos - r.pos) < 20;
        // Rows of this run first, then the nearest match carried over from an unfinished run.
        // The order matters when two members have the same name.
        const seen =
          (r.key && S.records.find((x) => x.key === r.key)) ||
          (d && S.records.find((x) => digits(x.phone) === d)) ||
          (r.username && S.records.find((x) => x.username === r.username)) ||
          S.records.find((x) => !x.old && near(x) && (x.name === r.name ? !x.phone || !d || digits(x.phone) === d : fits(x))) ||
          S.records.filter((x) => x.old && ((x.saved && r.saved && x.name === r.name) || (near(x) && fits(x))))
            .sort((a, b) => Math.abs(a.pos - r.pos) - Math.abs(b.pos - r.pos))[0];
        if (seen) {
          merge(seen, r);
          if (seen.old) { seen.old = false; seen.pos = r.pos; }
        } else { S.records.push(r); S.added++; added++; }
      } catch (_) {
        techOnce('badrow', 'row_skipped', { error: String(_ && _.message) });
        S.badRow = true;
      }
    }
    return added;
  }

  async function scan() {
    human(`Opened ${S.runChat} group`);
    let list = await ensureList(true);
    if (!list) throw new NoList('The member list did not open.');
    human(S.expected ? `Found ${S.expected} members in the list` : 'Found the member list');
    tech('list_open', { kind: list.kind, expected: S.expected, rows_on_screen: list.rows.length, first_row: shape(list.rows[0]) });
    if (list.kind === 'dialog' && list.scroller && list.scroller.scrollTop > 0) await travel(list.scroller, 0);
    await pace('read');

    const every = S.expected > 100 ? 40 : 20;
    let noted = 0;
    let quiet = 0;
    let failed = 0;
    while (quiet < 3) {
      const began = Date.now();
      const searches = S.queries;
      assertSameChat();
      list = sameList(list);
      if (!list) {
        failed++;
        tech('list_missing', { retry: failed });
        if (failed >= 3) throw new Danger('The member list failed to load three times in a row.');
        human('WhatsApp list stopped loading, waited and tried again');
        await pace('read');
        list = await ensureList(false);
        continue;
      }
      failed = 0;
      const added = collect(list);
      const seen = S.records.filter((x) => !x.old).length;
      S.steps++;
      if (S.slow && S.steps >= 3 && seen >= 10) { S.slow = false; tech('slow_start_over', { rows: seen }); }
      if (S.added >= LIMITS.members && !(S.expected && S.records.length <= S.expected && seen >= S.expected)) {
        while (S.added > LIMITS.members) { S.records.pop(); S.added--; }
        throw new Cap(`Reached the limit of ${LIMITS.members} members for one run.`);
      }
      if (seen >= noted + every) {
        noted = seen;
        human(`Reading members, ${seen}${S.expected ? ` of ${S.expected}` : ''} done`);
      }
      const end = atEnd(list.scroller);
      quiet = end && !added ? quiet + 1 : 0;
      tech('collect', {
        rows: list.rows.length, new: added, total: seen, end,
        scroll: list.scroller ? `${Math.round(list.scroller.scrollTop)}/${list.scroller.scrollHeight}` : 'none', retry: quiet
      });
      if (!end) await scrollStep(list.scroller);
      await pace('scroll');
      const owed = (S.queries - searches) * QUERY_GAP - (Date.now() - began);
      if (owed > 0) await sleep(owed);
    }
    // Anyone from an earlier, unfinished run who is no longer in the list has left the group.
    S.records = S.records.filter((x) => !x.old);
    S.scanned = true;
    tech('scan_done', { found: S.records.length, expected: S.expected, headings: S.junk.size });
  }

  // ---------- Profile lookups ----------
  const menuOpen = () => {
    for (const sel of SEL.menu) {
      const m = q(sel).find(visible);
      if (m) return m;
    }
    return null;
  };

  async function closeMenu() {
    if (!menuOpen()) return;
    const o = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    (menuOpen() || document.body).dispatchEvent(new KeyboardEvent('keydown', o));
    tech('menu_closed_with_escape');
    if (!await until(() => !menuOpen(), 1500)) {
      throw new Halt('A member menu would not close, so profile lookups were stopped.');
    }
  }

  // Picks only a "View ..." or "Contact info" item. Message, admin and remove items are never touched.
  function viewItem(menu) {
    const c = cells(menu).find((x) => RE.viewItem.test(x.text));
    return c ? c.el.closest('[role="menuitem"], li, button, [role="button"]') || c.el : null;
  }

  async function findRow(rec) {
    const list = await ensureList(false);
    if (!list) return null;
    const sc = list.scroller;
    if (sc) {
      const to = list.anchor
        ? sc.scrollTop + list.anchor.getBoundingClientRect().top + rec.pos - sc.getBoundingClientRect().top - sc.clientHeight / 3
        : rec.pos - sc.clientHeight / 3;
      await travel(sc, to);
      await pace('micro');
    }
    const now = memberList();
    if (!now) return null;
    return now.rows
      .map((el) => { try { return { el, r: parseRow(el), pos: posOf(el, now) }; } catch (_) { return null; } })
      .filter((x) => x && x.r && !x.r.phone && (rec.key && x.r.key ? x.r.key === rec.key : rec.username ? x.r.username === rec.username : x.r.name === rec.name))
      .sort((a, b) => Math.abs(a.pos - rec.pos) - Math.abs(b.pos - rec.pos))
      .map((x) => x.el)[0] || null;
  }

  // Opens a member's profile. The row's own menu goes first, because it cannot open a chat by itself.
  async function openMember(row) {
    if (S.useMenu) {
      await hover(row);
      await pace('micro');
      const arrow = iconButton(row, RE.downIcon, /menu/i);
      if (arrow) {
        await click(arrow, 'member menu arrow');
      } else {
        await clickGap();
        const inner = cells(row)[0].el;
        const b = inner.getBoundingClientRect();
        mouse(inner, 'contextmenu', b.left + 5, b.top + 5, { button: 2 });
        S.lastClick = Date.now();
        tech('right_click', { what: 'member_row' });
      }
      const profile = await viaMenu(await until(menuOpen, 2000), arrow ? 'menu arrow' : 'right click');
      if (profile) return profile;
      S.useMenu = false;
      tech('switch', { to: 'click_member_row' });
    }

    await click(row, 'member row');
    await pace('open');
    const hit = await until(() => {
      const t = chatTitle();
      if (t && t.text !== S.runChat) return 'chat';
      return openProfile() || menuOpen();
    }, 4000);
    if (hit === 'chat') {
      throw new Halt('Clicking a member opened a chat instead of a profile, so the checks were stopped. Nothing was sent.');
    }
    if (hit && hit === menuOpen()) return viaMenu(hit, 'row click');
    if (hit) return hit;
    if (!S.once.has('noprofile')) {
      techOnce('noprofile', 'profile_not_recognised', { row: shape(row) });
      diagnose();
    }
    return null;
  }

  async function viaMenu(menu, how) {
    if (!menu) { tech('no_menu', { how }); return null; }
    const item = viewItem(menu);
    if (!item) {
      const words = cells(menu).map((c) => (c.text.match(/^(message|view|make|remove|dismiss|add|block|report|verify|contact|copy|pin|voice|video)\b/i) || ['other'])[0]);
      tech('no_view_item', { how, items: words.join(',') });
      await closeMenu();
      return null;
    }
    await pace('micro');
    await click(item, 'view item');
    await pace('open');
    return until(openProfile, 4000);
  }

  // Name, number and username from an open profile. The number is looked for in this order:
  // header or subtitle, the "Phone number" row, then a wa.me or tel link.
  function readProfile(el) {
    const cs = cells(el).filter((c) => !RE.profile.test(c.text) && !c.el.closest('button') && [...c.text].length > 1);
    const isPhone = (c) => c && (RE.phone.test(c.text) || RE.localPhone.test(c.text));
    const label = cs.findIndex((c) => RE.phoneLabel.test(c.text));
    const first = cs.findIndex(isPhone);
    let phone = '';
    let via = '';
    if (first >= 0 && (label < 0 || first < label)) { phone = normalize(cs[first].text); via = 'header'; }
    else if (label >= 0) {
      const row = [cs[label + 1], cs[label - 1]].find(isPhone);
      if (row) { phone = normalize(row.text); via = 'phone_number_row'; }
    }
    if (!phone && first >= 0) { phone = normalize(cs[first].text); via = 'profile_text'; }
    if (!phone) {
      for (const a of q('a[href*="wa.me/"], a[href*="whatsapp.com/send"], a[href^="tel:"]', el)) {
        const m = decodeURIComponent(a.getAttribute('href')).match(/(?:wa\.me\/|phone=|tel:)\+?([\d\s-]{8,18})/);
        if (m) { phone = normalize(m[1]); via = 'link'; break; }
      }
    }
    const user = cs.find((c) => RE.username.test(c.text));
    const push = cs.find((c) => /^~\s*\S/.test(c.text));
    let name = push ? push.text.replace(/^~\s*/, '') : '';
    if (!name) {
      // The name is the text just above the number or username.
      const at = Math.min(first < 0 ? Infinity : first, user ? cs.indexOf(user) : Infinity);
      const above = Number.isFinite(at) && cs[at - 1];
      if (above && !RE.notMember.test(above.text) && !RE.contactStatus.test(above.text) && !RE.phoneLabel.test(above.text)) name = above.text;
    }
    return { phone, via, username: user ? user.text : '', name };
  }

  // Waits for the number, then looks once more further down the profile.
  async function numberFromProfile() {
    const read = () => { const p = openProfile(); return p && readProfile(p); };
    await until(() => { const got = read(); return got && got.phone; }, 3000);
    let got = read();
    if (got && !got.phone) {
      const p = openProfile();
      const sc = p && scrollerOf(cells(p)[0].el, document.body);
      if (sc && !atEnd(sc)) {
        await scrollStep(sc);
        await pace('read');
        const more = read();
        if (more) got = { ...more, name: got.name || more.name, username: got.username || more.username };
      }
    }
    return got || { phone: '', via: '', username: '', name: '' };
  }

  async function lookupAll() {
    const all = S.records.filter((r) => !r.phone && !r.isYou && !r.looked && (r.name || r.username));
    tech('lookup_plan', { without_number: all.length, usernames: all.filter((r) => r.username).length, on: S.checkProfiles });
    if (!S.checkProfiles) { S.unchecked = all.length; return; }
    if (!all.length) return;
    const todo = all.slice(0, LIMITS.profiles);
    const total = todo.length;
    S.lookupTotal = total;
    S.phase = 'lookup';
    human(`${all.length} members show no number in the list, checking their profiles one by one`);
    S.nextRest = Math.round(between(...REST_AFTER));
    const began = Date.now() - S.pausedMs;
    let failsInARow = 0;

    // A profile that does not open goes to the end of the queue for one more try.
    for (let turn = 0; turn < todo.length; turn++) {
      const rec = todo[turn];
      const second = turn >= total;
      if (S.opened >= LIMITS.profiles) break;
      let opened = false;
      let result = 'did_not_open';
      let via = '';
      let error = '';
      try {
        const row = await findRow(rec);
        const profile = row && await openMember(row);
        assertSameChat();
        if (!row) result = 'row_not_found';
        if (profile) {
          opened = true;
          S.opened++;
          const got = await numberFromProfile();
          await pace('read');
          result = got.phone ? 'number_found' : 'number_not_found';
          via = got.via;
          const owner = got.phone && S.records.find((x) => x !== rec && digits(x.phone) === digits(got.phone));
          if (owner && owner.name && rec.name && owner.name !== rec.name) {
            result = 'number_belongs_to_another_member_not_used';
          } else {
            if (!rec.name && got.name) { rec.name = got.name; result += ',name_found'; }
            if (!rec.username && got.username) rec.username = got.username;
            if (got.phone) rec.phone = got.phone;
          }
          rec.looked = true;
          rec.hidden = !got.phone;
          await leaveProfile();
        }
      } catch (e) {
        if (e instanceof Stopped || e instanceof Halt) {
          tech('profile', { n: turn + 1, opened, result: opened ? result : 'interrupted' });
          throw e;
        }
        error = String((e && e.message) || e);
      }
      if (!opened && !second) todo.push(rec);
      if (!second) S.lookupDone++;
      S.lookupMs = (Date.now() - S.pausedMs - began) / (turn + 1);
      tech('profile', { n: turn + 1, of: total, opened, result, ...(via ? { via } : {}), retry: second ? 1 : 0, ...(error ? { error } : {}) });
      const who = rec.name || rec.username;
      human(!opened ? `Could not open the profile of ${who}, ${second ? 'moved on' : 'will try once more at the end'}`
        : rec.phone ? 'Opened a profile to find a hidden number, found it'
          : `Could not see a number for ${who}`);
      if (!second && (S.lookupDone % 10 === 0 || S.lookupDone === total)) human(`Profiles checked ${S.lookupDone} of ${total}`);
      failsInARow = opened ? 0 : failsInARow + 1;
      if (!opened && second) S.missedLookup = true;
      if (failsInARow >= 3) throw new Halt('Three member profiles in a row would not open, so the checks were stopped.');
      if (turn === todo.length - 1) break;
      if (S.opened >= S.nextRest) {
        S.nextRest = S.opened + Math.round(between(...REST_AFTER));
        human('Taking a short pause, like a normal user');
        await pace('rest');
        tech('long_pause', { next_after: S.nextRest });
      } else {
        await pace('read');
      }
    }
    const left = all.filter((x) => !x.looked).length;
    if (all.length > total && left) {
      throw new Cap(`Reached the limit of ${LIMITS.profiles} profiles for one run. Profiles left to check: ${left}.`);
    }
  }

  // ---------- CSV ----------
  // Merge records that share a phone or a username. A shared name alone is not enough:
  // two members can both be "Rahim", and merging them would lose one or mix up their numbers.
  function finalRows() {
    const out = [];
    const byKey = new Map();
    for (const r of [...S.records].sort((a, b) => a.pos - b.pos)) {
      const rec = { ...r, phone: r.phone || r.maybePhone || '' };
      if (!rec.name && !rec.phone && !rec.username) { S.blank++; continue; }
      const keys = [digits(rec.phone), rec.username.toLowerCase()].filter(Boolean);
      const same = keys.map((k) => byKey.get(k)).find(Boolean);
      const keep = same || rec;
      if (same) merge(same, rec); else out.push(rec);
      keys.forEach((k) => byKey.set(k, keep));
    }
    return out;
  }

  function selfCheck(rows) {
    return {
      rows: rows.length,
      both: rows.filter((r) => r.name && r.phone).length,
      phoneOnly: rows.filter((r) => !r.name && r.phone).length,
      nameOnly: rows.filter((r) => !r.phone).length,
      junk: S.junk.size + S.blank
    };
  }

  // Members with a name but no number. Your own row does not count, and neither do members who
  // chose a username, because WhatsApp hides their number from everyone.
  const nameOnly = (rows) => rows.filter((x) => x.name && !x.phone && !x.username && !x.isYou).length;

  // yes: the profile was opened and shows no number. not checked: nobody looked.
  function hiddenState(x) {
    if (x.phone) return 'no';
    return x.hidden ? 'yes' : 'not checked';
  }

  function csvCell(v) {
    let s = String(v);
    // A name like "=1+1" must open as text in Excel, never as a formula.
    if (/^[=+\-@\t\r]/.test(s) && !RE.phone.test(s) && !/^@[\w.]+$/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(rows) {
    const lines = [['name', 'phone', 'username', 'is_admin', 'number_hidden']];
    for (const r of rows) lines.push([r.name, r.phone, r.username, r.isAdmin ? 'yes' : 'no', hiddenState(r)]);
    return '\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function fileNames(partial) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const tail = `-members-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${partial ? '_partial' : ''}.csv`;
    const base = [...S.runChat.replace(/[\\/:*?"<>|~%\u0000-\u001f\u007f]/g, ' ')]
      .slice(0, 60).join('').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '');
    return { filename: (base || 'whatsapp-group') + tail, fallbackName: 'whatsapp-group' + tail };
  }

  // Tags, roles and icon names only. No text, so it is safe to share in a bug report.
  function shape(el, depth = 0) {
    if (!el || depth > 7) return '';
    const a = ['role', 'data-testid', 'data-icon'].filter((n) => el.hasAttribute(n))
      .map((n) => `${n}=${el.getAttribute(n).replace(/\d{5,}/g, '#')}`).join(' ');
    const kids = [...el.children].filter((c) => !/^svg$/i.test(c.tagName)).slice(0, 6)
      .map((c) => shape(c, depth + 1)).filter(Boolean).join(',');
    return `${el.tagName.toLowerCase()}${a ? `[${a}]` : ''}${kids ? `(${kids})` : ''}`.slice(0, 900);
  }

  // ---------- Run ----------
  async function run(msg) {
    const chat = openChat();
    const kind = chatKind(chat);
    S = fresh();
    Object.assign(S, { running: true, runChat: chat.text, phase: 'scan', checkProfiles: msg.checkProfiles !== false, panelFocus: Date.now() });
    const before = unfinished.get(chat.text);
    if (before) S.records = before.map((x) => ({ ...x, old: true, looked: x.looked && Boolean(x.phone || x.username) }));
    tech('export_clicked', { after_cooldown_warning: Boolean(msg.anyway) }, 'popup');
    tech('start', {
      version: chrome.runtime.getManifest().version, language: document.documentElement.lang || 'unknown',
      window: `${innerWidth}x${innerHeight}`, group_check: kind, carried_over: S.records.length, pace_bias: S.bias.toFixed(2)
    });

    let error = null;
    try {
      checkHealth();
      await scan();
      await lookupAll();
    } catch (e) {
      error = e;
      tech('ended_early', { type: e instanceof Stopped ? 'stop_button' : e.constructor.name, ...(e instanceof Stopped ? {} : { error: String((e && e.message) || e) }) });
    }

    try {
      await finish(error);
    } catch (e) {
      S.outcome = 'error';
      S.reason = 'The CSV file could not be saved. Check that your browser allows downloads.';
      human(S.reason);
      tech('save_failed', { error: String((e && e.message) || e) });
    }
  }

  async function finish(error) {
    const stopped = error instanceof Stopped;
    const rows = finalRows();
    S.rows = rows.length;
    S.noNumber = rows.filter((x) => !x.phone).length;
    S.check = selfCheck(rows);
    S.danger = error instanceof Danger;
    tech('self_check', S.check);
    if (error && !stopped) {
      S.reason = error instanceof Halt ? error.message : 'Something unexpected happened on the page.';
      if (S.danger && error.kind) S.reason += ' Use WhatsApp normally for a while before you try again.';
    }
    if (S.danger && error.kind === 'warning') await chrome.storage.local.set({ warnedAt: Date.now() });
    // Only a run that really read members starts the cooldown.
    if (rows.length) await chrome.storage.local.set({ lastExport: Date.now() });

    if (!rows.length) {
      S.outcome = stopped ? 'stopped' : !error || error instanceof NoList ? 'empty' : 'error';
      human(stopped ? 'Stopped by you. No file was saved' : `${S.reason || 'No members were found.'} No file was saved`);
      return;
    }
    if (!S.scanned || (S.expected && rows.length < S.expected) || S.badRow) S.missing = 'members';
    else if (error || S.missedLookup) S.missing = 'numbers';
    const blank = nameOnly(rows);
    tech('name_only_check', { name_only: blank, of: rows.length, limit: `${NAME_ONLY_MAX * 100}%` });
    if (!S.missing && blank > rows.length * NAME_ONLY_MAX) {
      S.missing = 'numbers';
      S.reason = `${blank} of ${rows.length} members have a name but no number. That is more than ${NAME_ONLY_MAX * 100} percent.`;
    }

    if (S.missing) unfinished.set(S.runChat, S.records.map((x) => ({ ...x })));
    else unfinished.delete(S.runChat);

    const res = await chrome.runtime.sendMessage({ type: 'save-csv', csv: buildCsv(rows), ...fileNames(Boolean(S.missing)) });
    // The file name holds the group name, so it stays out of the technical log.
    const { filename, ...info } = res || { ok: false };
    tech('download', info, 'background');
    if (!res || !res.ok) throw new Error((res && res.error) || 'no reply from background');
    S.filename = filename;
    S.outcome = !S.missing ? 'done' : stopped ? 'stopped' : 'partial';

    const saved = `Saved ${rows.length} members to ${S.missing ? 'a partial CSV' : 'CSV'}, ${S.noNumber} without a number`;
    if (!S.missing) human(`Done. ${saved}`);
    else if (stopped) human(`Stopped by you. ${saved}`);
    else human(`${S.reason || (S.missing === 'members' ? 'Some members did not load.' : 'Some profiles would not open.')} ${saved}`);
  }

  function status(msg) {
    // During a run, answer from memory so the panel never adds page searches.
    if (msg.focused) S.panelFocus = Date.now();
    const t = S.running ? { text: S.runChat } : openChat();
    const out = {
      chat: t ? t.text : '', kind: S.running ? 'group' : chatKind(t),
      running: S.running, paused: S.paused, waiting: S.waiting, phase: S.phase, runChat: S.runChat, endChat: S.endChat,
      found: S.records.filter((x) => !x.old).length, expected: S.expected,
      lookupDone: S.lookupDone, lookupTotal: S.lookupTotal, lookupMs: S.lookupMs, unchecked: S.unchecked,
      outcome: S.outcome, reason: S.reason, missing: S.missing, danger: S.danger, filename: S.filename,
      rows: S.rows, noNumber: S.noNumber, check: S.check, logSeq
    };
    if (msg.logSeq !== logSeq) out.logs = { human: S.human, tech: S.tech, humanCut: S.humanCut, techCut: S.techCut };
    return out;
  }

  // The panel sends the name it is showing, so the wrong group can never be exported by a late click.
  function start(msg) {
    const t = openChat();
    if (S.running || !t || t.text !== msg.chat || chatKind(t) === 'not-group') return;
    run(msg).finally(() => {
      S.running = false;
      S.paused = false;
      const now = openChat();
      S.endChat = now ? now.text : '';
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'start') start(msg);
    else if (msg.type === 'stop' && S.running) { tech('stop_clicked', {}, 'popup'); S.stop = true; }
    else if (msg.type === 'clear-logs') { Object.assign(S, { human: [], tech: [], humanCut: 0, techCut: 0 }); logSeq++; }
    if (['start', 'stop', 'status', 'clear-logs'].includes(msg.type)) sendResponse(status(msg));
    return false;
  });
})();
