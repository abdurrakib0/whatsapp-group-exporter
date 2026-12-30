'use strict';

const $ = (id) => document.getElementById(id);
const WA = 'https://web.whatsapp.com/';
const EXPORT = 'Export group members to CSV';
const COOLDOWN_MIN = 10;
const PER_DAY = 5;
const ICON = {
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.3c2.2.8 3.5 2.9 3.5 5.7',
  chat: 'M4 5h16v11H11l-5 4v-4H4zM9 10.5h6',
  save: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  warn: 'M12 4 2.8 20h18.4zM12 10v4.5M12 17.3v.1'
};

let tabId = null;     // the WhatsApp tab this panel is following
let last = null;      // last status received from it
let shownChat = '';   // the name on screen, sent along with Export
let warning = null;   // { chat, text } while waiting for "Start anyway"
let logs = { human: [], tech: [], humanCut: 0, techCut: 0 };
let logSeq = -1;
let logTab = 'human';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

// ---------- Drawing ----------
function paint(v) {
  setText('group', v.group || 'No group open');
  $('chip').hidden = !v.chip;
  setText('chip', v.chip || '');
  document.body.className = v.tone || '';
  $('icon').setAttribute('d', v.icon);
  setText('title', v.title);
  setText('message', v.message);

  $('progress').hidden = !v.progress;
  if (v.progress) {
    const { now, total, unit } = v.progress;
    setText('number', String(now));
    setText('unit', total ? `of ${total} ${unit}` : `${unit} so far`);
    $('fill').style.width = total ? `${Math.min(100, Math.round((now / total) * 100))}%` : '0';
    if (total) {
      $('bar').setAttribute('aria-valuemax', total);
      $('bar').setAttribute('aria-valuenow', Math.min(now, total));
    } else {
      $('bar').removeAttribute('aria-valuemax');
      $('bar').removeAttribute('aria-valuenow');
    }
  }

  $('file').hidden = !v.file;
  setText('filename', v.file || '');
  $('check').hidden = !v.check;
  if (v.check) for (const k of Object.keys(v.check)) setText(`c-${k}`, String(v.check[k]));
  $('care').hidden = !v.file;
  $('option').hidden = !v.option;
  $('logbox').hidden = !v.log;

  setText('primary', v.primary || EXPORT);
  $('primary').disabled = !v.canPress;
  $('stop').hidden = !v.canStop;
}

const withCut = (kind) => {
  const cut = logs[`${kind}Cut`];
  return cut ? [`(trimmed: ${plural(cut, 'older line')} removed)`, ...logs[kind]] : logs[kind];
};

function paintLogs() {
  const box = $('lines');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  box.className = logTab;
  box.replaceChildren(...withCut(logTab).map((line) => {
    const div = document.createElement('div');
    div.textContent = line;
    return div;
  }));
  // Follow new lines, unless the person has scrolled up to read.
  if (atBottom) box.scrollTop = box.scrollHeight;
  setText('latest', logs.human[logs.human.length - 1] || '');
}

function pickTab(kind) {
  logTab = kind;
  for (const k of ['human', 'tech']) {
    $(`tab-${k}`).setAttribute('aria-selected', String(k === kind));
    $(`tab-${k}`).tabIndex = k === kind ? 0 : -1;
  }
  $('lines').setAttribute('aria-labelledby', `tab-${kind}`);
  paintLogs();
  $('lines').scrollTop = $('lines').scrollHeight;
}

// ---------- States ----------
const noGroup = (message) => ({ title: 'Open a group first', message, icon: ICON.chat, tone: 'calm' });

function viewOf(s) {
  if (s.running) return exportingView(s);
  // Keep a result on screen until the person moves to another chat.
  const showResult = s.outcome && s.chat === s.endChat;
  let v;
  if (showResult) v = resultView(s);
  else if (!s.chat) v = noGroup('Pick a group chat in WhatsApp. It will show up here.');
  else if (s.kind === 'not-group') v = noGroup('This chat is not a group. Pick a group chat and it will show up here.');
  else {
    v = {
      group: s.chat, title: 'Ready to export', icon: ICON.people, option: true, canPress: true,
      message: s.kind === 'group'
        ? 'All members go into one CSV file.'
        : 'Not sure this is a group yet. Export checks first and stops if it is not.'
    };
  }
  if (warning && warning.chat !== s.chat) warning = null;
  if (warning && v.canPress) {
    Object.assign(v, {
      title: 'Better to wait', message: warning.text, icon: ICON.warn, tone: 'amber', primary: 'Start anyway',
      progress: null, file: '', check: null
    });
  }
  v.log = logs.tech.length > 0;
  return v;
}

function timeLeft(s) {
  if (s.lookupDone < 2) return '';
  const min = Math.ceil(((s.lookupTotal - s.lookupDone) * s.lookupMs) / 60000);
  return ` About ${plural(Math.max(1, min), 'minute')} left.`;
}

function exportingView(s) {
  const lookup = s.phase === 'lookup' && s.lookupTotal > 0;
  const v = {
    group: s.runChat,
    chip: s.expected ? plural(s.expected, 'member') : '',
    title: lookup ? 'Checking profiles' : 'Finding members',
    message: lookup
      ? `Profiles checked ${s.lookupDone} of ${s.lookupTotal}.${timeLeft(s)}`
      : 'Keep this group open until it finishes.',
    icon: ICON.save,
    progress: lookup
      ? { now: s.lookupDone, total: s.lookupTotal, unit: 'profiles checked' }
      : { now: s.found, total: s.expected, unit: 'members found' },
    primary: 'Exporting', canStop: true, log: true
  };
  if (s.waiting) {
    Object.assign(v, {
      title: 'Open the member list', icon: ICON.people, tone: 'amber', primary: 'Waiting for the list',
      message: 'In WhatsApp, click the group name, then click View all under the members. The export continues by itself.'
    });
  }
  if (s.paused) {
    Object.assign(v, { title: 'Paused, tab not active', message: 'Click the WhatsApp tab to continue.', icon: ICON.warn, tone: 'amber' });
  }
  return v;
}

function resultView(s) {
  const sameChat = s.chat === s.runChat;
  const v = {
    group: s.runChat, chip: s.expected ? plural(s.expected, 'member') : '',
    option: true, primary: 'Retry', canPress: sameChat && s.kind !== 'not-group',
    file: s.filename, check: s.filename ? s.check : null, icon: ICON.warn, tone: 'amber'
  };
  const progress = { now: s.rows, total: s.expected, unit: 'members found' };
  const off = s.unchecked ? ' Profile checks were off.' : '';
  const blank = s.noNumber ? ` ${plural(s.noNumber, 'row')} ${s.noNumber === 1 ? 'has' : 'have'} no number.${off}` : '';

  if (s.outcome === 'done') {
    Object.assign(v, {
      title: 'Export complete', icon: ICON.check, tone: '', primary: 'Export again', progress,
      message: `${s.rows === 1 ? 'The only member is' : `All ${s.rows} members are`} in your file.${blank}`
    });
  } else if (s.outcome === 'stopped') {
    Object.assign(v, {
      title: 'Export stopped', progress: s.rows ? progress : null,
      message: s.missing === 'numbers' ? `You stopped before every number was read.${blank}` : 'You stopped before every member was found.'
    });
  } else if (s.outcome === 'partial') {
    Object.assign(v, {
      title: s.danger ? 'Stopped for safety' : s.missing === 'numbers' ? 'Some numbers are missing' : 'Some members are missing', progress,
      message: s.reason
        ? s.reason + (s.missing === 'numbers' ? blank : '')
        : s.missing === 'numbers'
          ? `Some member profiles would not open.${blank}`
          : 'The list stopped loading early. In group info, click View all, then try again.'
    });
  } else if (s.outcome === 'empty') {
    Object.assign(v, {
      title: 'No members found', icon: ICON.people, tone: 'calm',
      message: `${s.reason ? s.reason + ' ' : ''}Click the group name, then View all, then press Retry. Some groups show members to admins only.`
    });
  } else {
    Object.assign(v, {
      title: s.danger ? 'Stopped for safety' : 'Could not read this group',
      message: s.reason || 'WhatsApp may still be loading. Wait a few seconds, then try again.'
    });
  }
  if (!sameChat) v.message += ' Open the group again to retry.';
  return v;
}

// ---------- Talking to the WhatsApp tab ----------
const send = (msg) => chrome.tabs.sendMessage(tabId, { logSeq, focused: document.hasFocus(), ...msg });

// A WhatsApp tab that was open before the extension was installed has no
// content script yet, so inject it once and try again.
async function getStatus() {
  try {
    return await send({ type: 'status' });
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    return send({ type: 'status' });
  }
}

function lost(view) {
  last = null;
  shownChat = '';
  paint(view);
}

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const onWhatsApp = Boolean(tab && (tab.url || '').startsWith(WA));
  // Stay with a tab that is exporting, even if the person looks at another tab.
  if (!(last && last.running)) {
    const next = onWhatsApp ? tab.id : null;
    if (next !== tabId) logSeq = -1;
    tabId = next;
  }
  if (tabId === null) {
    lost(noGroup('Open web.whatsapp.com in this window, then pick a group chat.'));
    return;
  }
  try {
    const s = await getStatus();
    last = s;
    shownChat = s.chat;
    const newLogs = Boolean(s.logs);
    if (newLogs) { logs = s.logs; logSeq = s.logSeq; }
    paint(viewOf(s));
    if (newLogs) paintLogs();
  } catch (_) {
    lost({
      title: 'Lost contact with WhatsApp', icon: ICON.warn, tone: 'amber', log: logs.tech.length > 0,
      message: 'Reload the WhatsApp tab, then open the group again.'
    });
  }
}

async function loop() {
  try { await refresh(); } catch (_) { /* the next pass tries again */ }
  setTimeout(loop, 1000);
}

// ---------- Cooldown ----------
const today = () => new Date().toDateString();

async function reasonToWait() {
  const { lastExport = 0, warnedAt = 0, day = '', count = 0 } = await chrome.storage.local.get(['lastExport', 'warnedAt', 'day', 'count']);
  if (Date.now() - warnedAt < 24 * 3600000) {
    return 'The last export stopped because WhatsApp showed a warning. Use WhatsApp normally until tomorrow.';
  }
  const min = Math.floor((Date.now() - lastExport) / 60000);
  if (min < COOLDOWN_MIN) {
    return `Your last export ended ${min < 1 ? 'less than a minute' : plural(min, 'minute')} ago. Wait ${plural(COOLDOWN_MIN - min, 'more minute')} to keep your account safer.`;
  }
  if (day === today() && count >= PER_DAY) {
    return `You ran ${count} exports today. Wait until tomorrow to keep your account safer.`;
  }
  return '';
}

$('primary').addEventListener('click', async () => {
  $('primary').disabled = true;
  const anyway = Boolean(warning);
  if (!anyway) {
    const text = await reasonToWait();
    if (text) {
      warning = { chat: shownChat, text };
      refresh();
      return;
    }
  }
  warning = null;
  const { day = '', count = 0 } = await chrome.storage.local.get(['day', 'count']);
  await chrome.storage.local.set({ day: today(), count: day === today() ? count + 1 : 1 });
  try { await send({ type: 'start', chat: shownChat, checkProfiles: $('profiles').checked, anyway, logSeq: -1 }); } catch (_) { /* refresh reports it */ }
  refresh();
});
$('stop').addEventListener('click', async () => {
  try { await send({ type: 'stop' }); } catch (_) { /* refresh reports it */ }
  refresh();
});

// ---------- Log buttons ----------
$('toggle').addEventListener('click', () => {
  const open = $('log').hidden;
  $('log').hidden = !open;
  $('toggle').setAttribute('aria-expanded', String(open));
  $('toggle-label').textContent = open ? 'Hide log' : 'Show log';
  $('chevron').setAttribute('d', open ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6');
  if (open) $('lines').scrollTop = $('lines').scrollHeight;
});
for (const kind of ['human', 'tech']) {
  $(`tab-${kind}`).addEventListener('click', () => pickTab(kind));
  $(`tab-${kind}`).addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const other = kind === 'human' ? 'tech' : 'human';
    pickTab(other);
    $(`tab-${other}`).focus();
  });
}
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(withCut(logTab).join('\n'));
    $('copy').textContent = 'Copied';
  } catch (_) {
    $('copy').textContent = 'Copy failed';
  }
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
});
$('download').addEventListener('click', async () => {
  const text = ['HUMAN LOG', '', ...withCut('human'), '', '', 'TECHNICAL LOG', '', ...withCut('tech'), ''].join('\r\n');
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const filename = `group-exporter-logs-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.txt`;
  try {
    await chrome.downloads.download({ url: 'data:text/plain;charset=utf-8,' + encodeURIComponent('\uFEFF' + text), filename });
  } catch (_) {
    $('download').textContent = 'Download failed';
    setTimeout(() => { $('download').textContent = 'Download logs'; }, 1500);
  }
});
$('clear').addEventListener('click', async () => {
  try { await send({ type: 'clear-logs' }); } catch (_) { /* refresh reports it */ }
  refresh();
});

$('profiles').addEventListener('change', () => chrome.storage.local.set({ profiles: $('profiles').checked }));
chrome.storage.local.get({ profiles: true }).then((v) => { $('profiles').checked = v.profiles; });

$('version').textContent = `v${chrome.runtime.getManifest().version}`;
paint({ title: 'Checking WhatsApp', message: 'One moment.', icon: ICON.chat, tone: 'calm' });
loop();
