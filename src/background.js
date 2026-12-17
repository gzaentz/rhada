import { EDITS_KEPT, EDITS_KEY, EDITS_SENT, fromLocalFile, loadEdits, loadSettings, normalizeTemplates } from './settings.js';
import { autoTemplates, buildMessages, guessMessages, inputsNeeded, readGuess, templateLine } from './prompt.js';
import { cleanLessons, distillMessages, lesson } from './edits.js';
import { LOG_KEY, markReplies, pickVersion, recordSend } from './variants.js';
import { NetworkError, OpenRouterError, checkKey, costOf, editRequest, endpointsFor, guessRequest, isAllowed, keepNothing, modelExists, modelInputs, streamChat, zdrList } from './openrouter.js';

// The API key stays out of reach of scripts running inside web pages.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

const GMAIL = 'https://mail.google.com/';

// The toolbar button and the keyboard shortcut both land here.
chrome.action.onClicked.addListener(async (tab) => {
  const gmail = tab.url?.startsWith(GMAIL);
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'toggle' });
  } catch {
    // Chrome adds the panel only to Gmail tabs that load after the extension
    // does. A tab already open when it was installed or reloaded gets it now,
    // and so does any other site: pressing the shortcut there lets Rhada into
    // that tab only (activeTab), for as long as it shows that site.
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['dist/content.js'] });
      await chrome.tabs.sendMessage(tab.id, { type: 'toggle' });
    } catch {
      // Gmail still loading or showing an error page gets the panel once it
      // loads. A page Chrome keeps extensions out of, such as a new tab or
      // the Web Store, sends you to Gmail instead.
      if (!gmail) await showGmail();
    }
  }
});

// Anywhere else, go to Gmail: the Gmail tab used last, or a new one.
async function showGmail() {
  const tabs = await chrome.tabs.query({ url: `${GMAIL}*` });
  const tab = tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (!tab) {
    await chrome.tabs.create({ url: GMAIL });
    return;
  }
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

function describe(err, model) {
  if (err?.name === 'AbortError') return null;
  if (err?.name === 'TimeoutError') return { message: 'OpenRouter took too long. Try again.' };
  if (err instanceof NetworkError) {
    return { message: 'Could not reach OpenRouter. Check your connection and try again.' };
  }
  if (!(err instanceof OpenRouterError)) return { message: String(err?.message || err) };
  const { status, message } = err;
  if (status === 401) return { code: 'settings', message: 'OpenRouter rejected the API key.' };
  if (status === 402) return { message: `OpenRouter needs more credits: ${message}` };
  if (status === 429) return { message: 'OpenRouter is rate limiting this key. Try again in a moment.' };
  if (status === 400 || status === 404) {
    return { code: 'settings', message: `OpenRouter could not run "${model}": ${message}` };
  }
  return { message: `OpenRouter returned an error (${status}): ${message}` };
}

// The public zero-retention list, read again after 10 minutes or a failure.
const ZDR_FRESH = 10 * 60_000;
let zdr = null; // { at, list }
async function allowedFor(model) {
  if (!zdr || Date.now() - zdr.at > ZDR_FRESH) {
    const list = zdrList({ signal: AbortSignal.timeout(10_000) });
    zdr = { at: Date.now(), list };
    list.catch(() => {
      if (zdr?.list === list) zdr = null;
    });
  }
  const endpoints = endpointsFor(await zdr.list, model);
  return { only: keepNothing(endpoints), endpoints };
}

const noProvider = (model) => `No provider runs "${model}" with zero data retention. Pick another model in Options.`;

// Whether the model reads images and PDFs, asked once per model while the
// worker runs. If OpenRouter cannot say, the request goes ahead and its own
// error, if any, is shown.
const inputs = new Map();
// Reads PDFs, for an edit whose files the chosen model cannot read.
const READER = 'anthropic/claude-haiku-5.5';
async function cannotRead(model, needed) {
  if (!needed.length) return null;
  if (!inputs.has(model)) inputs.set(model, modelInputs(model, { signal: AbortSignal.timeout(10_000) }).catch(() => null));
  const known = await inputs.get(model);
  if (!known?.length) {
    inputs.delete(model);
    return null;
  }
  const missing = needed.filter((type) => !known.includes(type));
  if (!missing.length) return null;
  const what = missing.length === 2 ? 'images or PDFs' : missing[0] === 'image' ? 'images' : 'PDFs';
  return `"${model}" can't read ${what}. Remove them, or pick a model that can in Options.`;
}

// The shortcut as Chrome has it now, such as ⌃⇧E, or '' when none is set.
async function shortcut() {
  const commands = await chrome.commands.getAll();
  return commands.find((command) => command.name === '_execute_action')?.shortcut || '';
}

// One port per edit. Closing the port cancels the request. A request with
// `prefetch` comes from a reply box that just opened (Ready on Reply): it runs
// only when that setting is on and a key is saved, and says so with `start`.
// A templates.local.json beside the manifest (kept out of git) is read when
// Rhada is installed or reloaded, once per version of the file, so a template
// removed in Options stays removed until the file changes it.
chrome.runtime.onInstalled.addListener(async () => {
  const file = await fetch(chrome.runtime.getURL('templates.local.json')).then((r) => (r.ok ? r.text() : ''), () => '');
  const saved = await chrome.storage.local.get(['templates', 'facts', 'templatesFile']);
  if (!file || saved.templatesFile === file) return;
  await chrome.storage.local.set({ ...fromLocalFile(saved, file, saved.templatesFile), templatesFile: file });
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'edit') return;
  const cancel = new AbortController();
  let open = true;
  const post = (msg) => {
    if (open) port.postMessage(msg);
  };
  port.onDisconnect.addListener(() => {
    open = false;
    cancel.abort();
  });

  port.onMessage.addListener(async (context) => {
    const settings = await loadSettings();
    if (context.prefetch && (!settings.replyOnOpen || !settings.openRouterKey)) {
      post({ type: 'off' });
      return;
    }
    if (!settings.openRouterKey) {
      post({ type: 'error', code: 'settings', message: 'Add your OpenRouter API key to start.' });
      return;
    }
    const edits = settings.learnFromEdits ? (await loadEdits()).slice(-EDITS_SENT) : [];
    if (context.prefetch) post({ type: 'start', shortcut: await shortcut() });
    const started = Date.now();
    const messages = buildMessages(settings, context, edits);
    const needed = inputsNeeded(messages);
    // A model that cannot read what was added hands this one edit to one that can.
    let model = settings.model;
    try {
      const unreadable = await cannotRead(model, needed);
      if (unreadable && model !== READER && !(await cannotRead(READER, needed))) model = READER;
      else if (unreadable) {
        post({ type: 'error', code: 'settings', message: unreadable });
        return;
      }
      // Named one by one, so nothing goes to an endpoint that keeps data,
      // whatever the OpenRouter account allows. No such endpoint: no request.
      let text = '';
      // On Auto, the first line may name the template picked: held back until it is known.
      const line = templateLine(autoTemplates(settings, context).map((t) => t.name));
      const show = (piece) => {
        if (!piece) return;
        text += piece;
        post({ type: 'delta', text: piece });
      };
      const attempt = async () => {
        const { only, endpoints } = await allowedFor(model);
        if (!only.length) return null;
        return streamChat({
          apiKey: settings.openRouterKey,
          signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(120_000)]),
          body: editRequest({ model, messages, only, needed }),
          onText: (piece) => show(line.push(piece)),
          // Chrome stops an idle worker after 30 s. A message on the port while
          // the model is still thinking keeps this one awake.
          onWait: () => post({ type: 'wait' }),
          // A second guard: an answer from any other provider is thrown away unread.
          onProvider(name) {
            if (!isAllowed(name, endpoints, only)) throw new Error(`OpenRouter sent this to ${name}, which is not on the zero-retention list. Nothing was shown.`);
          },
        });
      };
      // A connection that drops before any text came back is tried once more
      // after a second: a brief network blip should not end the edit.
      const result = await attempt().catch(async (err) => {
        if (!(err instanceof NetworkError) || text || line.held() || cancel.signal.aborted) throw err;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return attempt();
      });
      if (!result) {
        post({ type: 'error', code: 'settings', message: noProvider(model) });
        return;
      }
      const { finish, usage } = result;
      show(line.flush());
      const meta = { ms: Date.now() - started, cost: costOf(usage), ...(line.used && { template: line.used }) };
      if (finish === 'stop') post({ type: 'done', text: text.trim(), meta });
      else if (finish === 'content_filter') post({ type: 'error', message: 'The model declined to edit this draft.' });
      // Never offer half an email as the result.
      else post({ type: 'error', message: 'The edit was cut off before it finished. Try again.' });
    } catch (err) {
      const problem = describe(err, model);
      if (problem) post({ type: 'error', ...problem });
    }
  });
});

// Which template Enter will use, before anything is written: a name, '' for
// none, or null when the guess failed and Auto should decide. Only through the
// same zero-retention providers as an edit, and only when templates could apply.
async function guessTemplate(context) {
  const settings = await loadSettings();
  if (!settings.openRouterKey) return null;
  const names = autoTemplates(settings, context).map((t) => t.name);
  if (!names.length) return '';
  const { only, endpoints } = await allowedFor(settings.model);
  if (!only.length) return null;
  let text = '';
  const { finish } = await streamChat({
    apiKey: settings.openRouterKey,
    signal: AbortSignal.timeout(20_000),
    body: guessRequest({ model: settings.model, messages: guessMessages(settings, context), only }),
    onText(piece) {
      text += piece;
    },
    onWait() {},
    onProvider(name) {
      if (!isAllowed(name, endpoints, only)) throw new Error('not on the zero-retention list');
    },
  });
  return finish === 'stop' || finish === 'length' ? readGuess(text, names) : null;
}

// The template send log, changed one write at a time.
const loadLog = async () => (await chrome.storage.local.get(LOG_KEY))[LOG_KEY] ?? [];
let logWrites = Promise.resolve();
function changeLog(change) {
  logWrites = logWrites
    .then(async () => {
      const log = await loadLog();
      const next = change(log);
      if (next !== log) await chrome.storage.local.set({ [LOG_KEY]: next });
    })
    .catch(() => {});
}

// A draft Rhada wrote was sent: keep how the writer changed it, if they did.
// Stored with the settings, so only the extension can read it.
async function learn({ before, after }) {
  const settings = await loadSettings();
  const edit = settings.learnFromEdits ? lesson(before, after) : null;
  if (!edit) return;
  const edits = await loadEdits();
  await chrome.storage.local.set({ [EDITS_KEY]: [...edits, edit].slice(-EDITS_KEPT) });
  await distill(settings, edit);
}

// Folds one edit into the lessons, through the same zero-retention providers
// as an edit. Any failure leaves the lessons as they were.
async function distill(settings, edit) {
  if (!settings.openRouterKey) return;
  const { only, endpoints } = await allowedFor(settings.model);
  if (!only.length) return;
  let text = '';
  const { finish } = await streamChat({
    apiKey: settings.openRouterKey,
    signal: AbortSignal.timeout(60_000),
    body: {
      model: settings.model,
      max_tokens: 1500,
      provider: { zdr: true, data_collection: 'deny', only },
      reasoning: { effort: 'low' },
      messages: distillMessages(settings.lessons, edit),
    },
    onText(piece) {
      text += piece;
    },
    onWait() {},
    onProvider(name) {
      if (!isAllowed(name, endpoints, only)) throw new Error('not on the zero-retention list');
    },
  });
  const lessons = finish === 'stop' ? cleanLessons(text) : null;
  if (!lessons) return;
  // The writer may have changed them in Options meanwhile: theirs win.
  const { lessons: now = '' } = await chrome.storage.local.get('lessons');
  if (now !== settings.lessons) return;
  await chrome.storage.local.set({ lessons });
}

let learning = Promise.resolve();

// Options page: check the saved key and model without spending anything.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'open-options') {
    chrome.runtime.openOptionsPage();
    return false;
  }
  if (msg?.type === 'learn') {
    learning = learning.then(() => learn(msg)).catch(() => {});
    return false;
  }
  // Ready on Reply asks before it touches the page, so with it off nothing happens.
  if (msg?.type === 'ready-on-reply') {
    loadSettings().then(
      (settings) => sendResponse(Boolean(settings.replyOnOpen && settings.openRouterKey)),
      () => sendResponse(false),
    );
    return true;
  }
  // Sites where the writer turned on reading the page, by hostname.
  if (msg?.type === 'guess-template') {
    guessTemplate(msg.context).then(sendResponse, () => sendResponse(null));
    return true;
  }
  // Template versions: which one to write next, and each send and reply.
  if (msg?.type === 'variant-pick') {
    loadSettings().then(
      async (settings) => {
        const template = normalizeTemplates(settings.templates).find((t) => t.name === msg.template);
        sendResponse(template ? pickVersion(template, await loadLog(), msg.key).label : null);
      },
      () => sendResponse(null),
    );
    return true;
  }
  if (msg?.type === 'variant-sent') {
    changeLog((log) => recordSend(log, msg.send));
    return false;
  }
  if (msg?.type === 'variant-check') {
    changeLog((log) => markReplies(log, msg.seen));
    return false;
  }
  if (msg?.type === 'templates') {
    loadSettings().then(
      (settings) => sendResponse(normalizeTemplates(settings.templates).map(({ name, text, variants }) => ({ name, text, variants }))),
      () => sendResponse([]),
    );
    return true;
  }
  if (msg?.type === 'page-site') {
    chrome.storage.local.get('pageSites').then(
      ({ pageSites = {} }) => sendResponse(pageSites[msg.site] !== false),
      () => sendResponse(false),
    );
    return true;
  }
  if (msg?.type === 'set-page-site') {
    chrome.storage.local.get('pageSites').then(({ pageSites = {} }) => {
      // On is the default, so only a site turned off is kept.
      if (msg.on) delete pageSites[msg.site];
      else pageSites[msg.site] = false;
      return chrome.storage.local.set({ pageSites });
    });
    return false;
  }
  if (msg?.type !== 'check-key') return false;
  (async () => {
    const { openRouterKey, model } = await loadSettings();
    if (!openRouterKey) return { ok: false, message: 'No API key saved yet.' };
    try {
      // All three at once, and never so long that Chrome stops this worker first.
      const signal = AbortSignal.timeout(10_000);
      zdr = null; // read the list fresh
      const [key, exists, allowed] = await Promise.allSettled([
        checkKey(openRouterKey, { signal }),
        modelExists(model, { signal }),
        allowedFor(model),
      ]);
      for (const check of [key, exists]) if (check.status === 'rejected') throw check.reason;
      if (!exists.value) return { ok: false, message: `OpenRouter has no model called "${model}".` };
      if (allowed.status === 'rejected') throw allowed.reason;
      if (!allowed.value.only.length) {
        return { ok: false, message: `no provider runs "${model}" with zero data retention. Pick another model.` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, message: describe(err, model)?.message || 'Check failed.' };
    }
  })().then(sendResponse);
  return true;
});
