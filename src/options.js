import { DEFAULTS, EDITS_KEY, FLAGS, loadEdits, loadSettings, normalizeTemplates } from './settings.js';
import { LOG_KEY, describeStats, variantStats } from './variants.js';
import { CONTRACT } from './prompt.js';

// Every change saves as you go. The key and model are checked once you leave
// the field, and a problem stays under the model until it is fixed.
// Templates are a list with an editor of their own, below.
const FIELDS = Object.keys(DEFAULTS).filter((name) => name !== 'templates');
const CHECKED = ['openRouterKey', 'model'];
const form = document.getElementById('form');
const status = document.getElementById('status');
const check = document.getElementById('check');
const kept = document.getElementById('kept');
const forget = document.getElementById('forget');
const restores = [...document.querySelectorAll('[data-restore]')];
const field = (name) => document.getElementById(name);
const isFlag = (name) => FLAGS.includes(name);

let saved = null;
// An emptied text field means its default. Switches are on or off.
const value = (name) => (isFlag(name) ? field(name).checked : field(name).value.trim() || DEFAULTS[name]);
const read = () => Object.fromEntries(FIELDS.map((name) => [name, value(name)]));

let fade = 0;
function show(text) {
  clearTimeout(fade);
  status.textContent = text;
  if (text === 'Saved') fade = setTimeout(() => show(''), 1600);
}

// "Restore default" shows only beside a field that differs from its default.
function sync() {
  for (const button of restores) {
    const name = button.dataset.restore;
    button.hidden = field(name).value.trim() === DEFAULTS[name];
  }
}

function fill(values) {
  for (const name of FIELDS) {
    if (isFlag(name)) field(name).checked = values[name];
    else field(name).value = values[name];
  }
  sync();
}

// Saves run one after another, so a slow one never lands after a newer one.
let queue = Promise.resolve();
function persist() {
  queue = queue.then(async () => {
    const values = read();
    if (!saved || FIELDS.every((name) => values[name] === saved[name])) return;
    // A setting left at its default is not stored, so a better default in a
    // later version reaches it.
    const own = FIELDS.filter((name) => values[name] !== DEFAULTS[name]);
    try {
      await chrome.storage.local.set(Object.fromEntries(own.map((name) => [name, values[name]])));
      await chrome.storage.local.remove(FIELDS.filter((name) => !own.includes(name)));
      saved = values;
      show('Saved');
    } catch (err) {
      show(`Could not save: ${err.message}`);
    }
  });
  return queue;
}

let typing = 0;
function later() {
  clearTimeout(typing);
  typing = setTimeout(persist, 500);
}
const now = () => {
  clearTimeout(typing);
  return persist();
};

async function verify() {
  await now();
  if (!saved?.openRouterKey) {
    check.textContent = '';
    return;
  }
  check.textContent = 'Checking…';
  check.className = 'help';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'check-key' });
    check.textContent = result.ok ? '' : result.message.replace(/^./, (c) => c.toUpperCase());
    check.className = result.ok ? 'help' : 'help bad';
  } catch {
    check.textContent = 'The key could not be checked. Leave the field again to retry.';
    check.className = 'help bad';
  }
}

// How many sent emails Rhada has kept to learn from.
async function count() {
  const edits = await loadEdits();
  kept.textContent = edits.length ? `${edits.length} ${edits.length === 1 ? 'edit' : 'edits'} kept.` : '';
  forget.hidden = !edits.length;
}

document.getElementById('contract').textContent = CONTRACT;

loadSettings().then((settings) => {
  saved = settings;
  fill(settings);
  // Half-written cards come back as typed.
  for (const template of Array.isArray(settings.templates) ? settings.templates : normalizeTemplates(settings.templates)) addCard(template ?? {});
  if (settings.openRouterKey) verify();
  else field('openRouterKey').focus();
});
count();
const showStats = (log = []) => {
  stats = variantStats(log);
  list.querySelectorAll('.template').forEach((card) => card.refresh?.());
};
chrome.storage.local.get(LOG_KEY).then((got) => showStats(got[LOG_KEY]));
chrome.storage.onChanged.addListener((changes) => {
  if (LOG_KEY in changes) showStats(changes[LOG_KEY].newValue);
  if (EDITS_KEY in changes) count();
  // New lessons appear unless you are changing them yourself.
  if ('lessons' in changes && saved) {
    const lessons = changes.lessons.newValue ?? DEFAULTS.lessons;
    if (document.activeElement !== field('lessons') && field('lessons').value.trim() === saved.lessons) {
      field('lessons').value = lessons;
      sync();
    }
    saved = { ...saved, lessons };
  }
});
forget.addEventListener('click', async () => {
  await chrome.storage.local.remove(EDITS_KEY);
  kept.focus();
});

form.addEventListener('submit', (e) => e.preventDefault());
form.addEventListener('input', (e) => {
  sync();
  if (isFlag(e.target.id)) now();
  else later();
});
// Leaving a field saves it at once and shows an emptied one at its default.
form.addEventListener('change', (e) => {
  const name = e.target.id;
  if (!FIELDS.includes(name) || isFlag(name)) return;
  if (!field(name).value.trim()) field(name).value = DEFAULTS[name];
  sync();
  if (CHECKED.includes(name)) verify();
  else now();
});
addEventListener('pagehide', () => {
  if (templateTimer) saveTemplates();
  now();
});

for (const button of restores) {
  button.addEventListener('click', () => {
    const input = field(button.dataset.restore);
    input.value = DEFAULTS[button.dataset.restore];
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
  });
}

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 's') {
    e.preventDefault();
    now();
  }
});

// The shortcut as Chrome has it now, which may not be the one suggested.
chrome.commands.getAll().then((commands) => {
  const shortcut = commands.find((command) => command.name === '_execute_action')?.shortcut;
  document.getElementById('shortcut').textContent = shortcut || '';
  document.getElementById('withShortcut').hidden = !shortcut;
  document.getElementById('noShortcut').hidden = Boolean(shortcut);
});
document.getElementById('shortcuts').addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

// ---- Templates: a card each, saved as you type ------------------------------

const list = document.getElementById('templateList');
const addButton = document.getElementById('addTemplate');

// Version A is the template's message; Add variant tests others against it.
// Each shows how many emails it went out in and how many got an answer.
let stats = {};
const statsLine = (card, label) => describeStats(stats[card.querySelector('.name-input').value.trim()]?.[label]);

function addCard({ name = '', when = '', text = '', variants = [] } = {}) {
  const card = document.createElement('div');
  card.className = 'template';
  const top = document.createElement('div');
  top.className = 'row';
  const nameInput = Object.assign(document.createElement('input'), { className: 'name-input', value: name, placeholder: 'Name it, like Research share', maxLength: 40 });
  nameInput.setAttribute('aria-label', 'Template name');
  const remove = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Remove' });
  top.append(nameInput, remove);
  const whenLabel = Object.assign(document.createElement('span'), { className: 'sub', textContent: 'Use when' });
  const whenInput = Object.assign(document.createElement('input'), { value: when, placeholder: 'A prospect asks to see accounts', maxLength: 300 });
  whenInput.setAttribute('aria-label', 'Use when');
  const versionsBox = document.createElement('div');
  versionsBox.className = 'versions';
  const addVariant = Object.assign(document.createElement('button'), { type: 'button', className: 'add', textContent: 'Add variant' });
  card.append(top, whenLabel, whenInput, versionsBox, addVariant);
  addVersion(card, versionsBox, { label: 'A', text });
  for (const variant of variants) addVersion(card, versionsBox, variant);
  const refresh = () => {
    const tested = versionsBox.children.length > 1;
    versionsBox.querySelectorAll('.version').forEach((row) => {
      row.querySelector('.label').textContent = tested ? `Message · ${row.dataset.label}` : 'Message';
      row.querySelector('.stats').hidden = !tested;
      row.querySelector('.stats').textContent = statsLine(card, row.dataset.label);
    });
    addVariant.hidden = versionsBox.children.length >= 6;
  };
  card.refresh = refresh;
  refresh();
  addVariant.addEventListener('click', () => {
    const used = new Set([...versionsBox.children].map((row) => row.dataset.label));
    const label = ['B', 'C', 'D', 'E', 'F'].find((l) => !used.has(l));
    addVersion(card, versionsBox, { label, text: '' }).focus();
    refresh();
  });
  remove.setAttribute('aria-label', `Remove template ${name || ''}`.trim());
  nameInput.addEventListener('input', () => {
    remove.setAttribute('aria-label', `Remove template ${nameInput.value.trim()}`.trim());
    refresh();
  });
  remove.addEventListener('click', () => {
    card.remove();
    saveTemplates();
    addButton.focus();
  });
  list.append(card);
  return nameInput;
}

// One version's message, with its results, and for B on: Pause and Remove.
function addVersion(card, box, { label, text = '', paused = false }) {
  const row = document.createElement('div');
  row.className = 'version';
  row.dataset.label = label;
  if (paused) row.dataset.paused = '';
  const head = document.createElement('div');
  head.className = 'sub version-head';
  const name = Object.assign(document.createElement('span'), { className: 'label' });
  const result = Object.assign(document.createElement('span'), { className: 'stats' });
  head.append(name, result);
  const input = Object.assign(document.createElement('textarea'), {
    value: text,
    placeholder: label === 'A' ? 'Hi [first name],\n\nI ran some research for [their company]. These 3 stood out: …' : 'Another way to write it, to test against A',
  });
  input.setAttribute('aria-label', label === 'A' ? 'Template message' : `Variant ${label} message`);
  row.append(head, input);
  if (label !== 'A') {
    const actions = document.createElement('div');
    actions.className = 'version-actions';
    const pause = Object.assign(document.createElement('button'), { type: 'button', textContent: paused ? 'Resume' : 'Pause' });
    pause.setAttribute('aria-label', `${paused ? 'Resume' : 'Pause'} variant ${label}`);
    const drop = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Remove' });
    drop.setAttribute('aria-label', `Remove variant ${label}`);
    pause.addEventListener('click', () => {
      const now = !('paused' in row.dataset);
      if (now) row.dataset.paused = '';
      else delete row.dataset.paused;
      pause.textContent = now ? 'Resume' : 'Pause';
      pause.setAttribute('aria-label', `${now ? 'Resume' : 'Pause'} variant ${label}`);
      saveTemplates();
    });
    drop.addEventListener('click', () => {
      row.remove();
      card.refresh();
      saveTemplates();
    });
    actions.append(pause, drop);
    row.append(actions);
  }
  box.append(row);
  return input;
}

let templateTimer = 0;
function saveTemplates() {
  clearTimeout(templateTimer);
  templateTimer = 0;
  queue = queue.then(async () => {
    const templates = [...list.querySelectorAll('.template')].map((card) => {
      const [name, when] = card.querySelectorAll('input');
      const [first, ...rest] = card.querySelectorAll('.version');
      const variants = rest
        .map((row) => ({ label: row.dataset.label, text: row.querySelector('textarea').value.trim(), ...('paused' in row.dataset && { paused: true }) }))
        .filter((v) => v.text);
      return { name: name.value.trim(), when: when.value.trim(), text: first.querySelector('textarea').value.trim(), ...(variants.length && { variants }) };
    });
    // A half-written card is kept as typed; the panel shows only finished ones.
    const kept = templates.filter((t) => t.name || t.when || t.text);
    try {
      if (kept.length) await chrome.storage.local.set({ templates: kept });
      else await chrome.storage.local.remove('templates');
      show('Saved');
    } catch (err) {
      show(`Could not save: ${err.message}`);
    }
  });
}
list.addEventListener('input', () => {
  clearTimeout(templateTimer);
  templateTimer = setTimeout(saveTemplates, 500);
});
list.addEventListener('focusout', () => {
  if (templateTimer) saveTemplates();
});
addButton.addEventListener('click', () => addCard().focus());
