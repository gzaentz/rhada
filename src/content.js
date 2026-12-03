import { BODY, MORE_SEND, SCHEDULE, SEND, bodyOf, expandThread, isForward, readContext, readDraft, readOpenThread, replaceDraft, threadKey } from './gmail.js';
import { textToHtml, textToNodes } from './format.js';
import { BLANK } from './edits.js';
import { createDictation } from './dictation.js';
import { FOLLOW_UP } from './prompt.js';
import { lineHashes, versions } from './variants.js';
import { FileProblem, MAX_FILES, readAttachment } from './files.js';
import { fieldOf, focusedField, pageContext, readField, readPage, replaceField } from './field.js';

// In Gmail it knows drafts, threads and sends. Anywhere else it works on the
// text box with the cursor, and knows only the site.
const IN_GMAIL = location.hostname === 'mail.google.com';
const readBox = (box) => (IN_GMAIL ? readDraft(box) : readField(box));

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

// Black and white. The one bright thing is the next action.
const CSS = `
:host { all: initial; position: fixed; top: 8px; left: 50%; transform: translateX(-50%);
  z-index: 2147483647; width: min(1200px, calc(100vw - 32px)); }
.card { --fg: #ececec; --bright: #fff; --muted: #8c8c8c; --line: #1a1a1a; --line-2: #333; --danger: #d9774b;
  position: relative; display: flex; flex-direction: column; max-height: 76vh; overflow: hidden;
  color-scheme: dark; color: var(--fg); background: #000; border: 1px solid #242424; border-radius: 14px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, .34), 0 4px 14px rgba(0, 0, 0, .18);
  font: 14px/21px ${FONT}; -webkit-font-smoothing: antialiased; animation: rise .16s ease-out; }
/* While the model works, a thin light runs along the top edge. */
.card::before { content: ''; position: absolute; inset: 0 0 auto; height: 1px; pointer-events: none; opacity: 0;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, .12) 35%, #fff 50%, rgba(255, 255, 255, .12) 65%, transparent) 150% 0 / 200% 100%; }
.card.loading::before { opacity: 1; animation: glint 1.4s linear infinite; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@keyframes glint { to { background-position: -50% 0; } }
@keyframes breathe { 50% { box-shadow: 0 0 0 4px rgba(255, 255, 255, .14); } }
@media (prefers-reduced-motion: reduce) {
  .card, .card.loading::before, .icon.listening { animation: none; }
  .out, button { transition: none; }
}
.side, .result { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.result { flex: 1 1 auto; }
/* With a result, the panel is short and wide: asking on the left, the email on the right. */
.card.split { flex-direction: row; max-height: min(340px, 70vh); }
.card.split .side { flex: 0 0 min(480px, 42%); overflow-y: auto; border-right: 1px solid var(--line); scrollbar-width: thin; scrollbar-color: var(--line-2) transparent; }
.card.split .out { border-top: 0; padding-right: 50px; }
@media (max-width: 760px) {
  .card.split { flex-direction: column; max-height: 76vh; }
  .card.split .side { flex: none; overflow: visible; border-right: 0; }
  .card.split .out { border-top: 1px solid var(--line); padding-right: 18px; }
}
.top { display: flex; align-items: flex-start; gap: 4px; padding: 13px 48px 12px 16px; }
/* Close sits in the panel's own corner, also when the panel splits in two. */
button.icon.close { position: absolute; top: 11px; right: 8px; z-index: 1; width: 32px; height: 32px; border-radius: 8px; }
/* Any empty part of the panel moves it; the email's text stays selectable. */
.card { cursor: grab; }
.out { cursor: auto; }
.top, .foot { touch-action: none; }
.card.moving, .card.moving * { cursor: grabbing; user-select: none; }
.mark { flex: none; margin: 4px 10px 0 0; color: var(--bright); }
slot { display: block; flex: 1; min-width: 0; padding-top: 1px; }
.files { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 12px 42px; }
.file { box-sizing: border-box; display: flex; align-items: center; gap: 7px; max-width: 240px; height: 30px;
  padding: 0 2px 0 10px; border: 1px solid var(--line-2); border-radius: 8px; color: var(--fg);
  font-size: 12.5px; line-height: 18px; transition: opacity .15s; }
.file.image { padding-left: 3px; }
.file.reading { opacity: .45; }
.file canvas { flex: none; width: 22px; height: 22px; border-radius: 5px; }
.file span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.file button.icon { flex: none; width: 24px; height: 24px; border-radius: 6px; }
.card.dropping { border-color: var(--bright); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 16px 14px 42px; }
.notice { padding: 11px 18px 12px; border-top: 1px solid var(--line); color: var(--muted); }
.notice.error { color: var(--danger); }
.out { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px 18px 18px;
  border-top: 1px solid var(--line); overflow-wrap: anywhere; transition: opacity .15s;
  scrollbar-width: thin; scrollbar-color: var(--line-2) transparent; }
.out:empty { display: none; }
.out.stale { opacity: .35; }
.out a { color: var(--bright); text-underline-offset: 2px; text-decoration-color: rgba(255, 255, 255, .4); }
.out b { color: var(--bright); font-weight: 600; }
.out mark { cursor: pointer; color: var(--bright); background: rgba(255, 255, 255, .14); border-radius: 3px; padding: 0 2px; }
.out ul, .out ol { margin: 0; padding-left: 22px; }
::selection { background: rgba(255, 255, 255, .25); }
.note { padding: 0 18px 12px; color: var(--muted); font-size: 12px; line-height: 17px; }
.foot { box-sizing: border-box; display: flex; align-items: center; gap: 6px; min-height: 52px;
  padding: 9px 10px 9px 18px; border-top: 1px solid var(--line); }
.hint { flex: 1; color: var(--muted); font-size: 12px; line-height: 18px; }
.meta { margin-right: 6px; color: var(--muted); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
kbd { margin-right: 1px; padding: 1px 5px; border: 1px solid var(--line-2); border-radius: 4px;
  background: rgba(255, 255, 255, .04); color: var(--fg); font: 500 11px/16px ${FONT}; }
button { all: unset; box-sizing: border-box; cursor: pointer; border-radius: 7px; padding: 5px 12px;
  color: var(--muted); font: 500 13px/20px ${FONT}; transition: color .12s, background .12s, border-color .12s; }
button:hover { color: var(--bright); background: rgba(255, 255, 255, .07); }
button:focus-visible { outline: 2px solid var(--bright); outline-offset: 2px; }
button.primary { color: #0a0a0a; background: var(--bright); }
button.primary:hover { color: #0a0a0a; background: #dcdcdc; }
button:disabled { opacity: .35; cursor: default; pointer-events: none; }
button.icon { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; }
button.icon.listening { color: #0a0a0a; background: var(--bright); animation: breathe 1.6s ease-in-out infinite; }
button.chip { padding: 3px 11px; border: 1px solid var(--line-2); border-radius: 999px; color: var(--fg);
  font-size: 12.5px; line-height: 18px; }
button.chip:hover { border-color: #5c5c5c; background: rgba(255, 255, 255, .04); }
select.menu { appearance: none; padding: 3px 26px 3px 11px; border: 1px solid var(--line-2); border-radius: 999px; cursor: pointer;
  color: var(--fg); font: 500 12.5px/18px ${FONT}; background: transparent url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%238c8c8c' stroke-width='1.4'/%3E%3C/svg%3E") no-repeat right 10px center; }
select.menu:hover { border-color: #5c5c5c; }
select.menu:focus-visible { outline: 2px solid var(--bright); outline-offset: 2px; }
select.menu option { color: #ececec; background: #0a0a0a; }
button.chip[aria-pressed="true"] { color: #0a0a0a; border-color: var(--bright); background: var(--bright); }
[hidden] { display: none !important; }
`;

// Ready on Reply's note at the bottom of the screen.
const PILL_CSS = `
:host { all: initial; position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483646; }
button { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 9px; padding: 7px 9px 7px 14px;
  border-radius: 999px; cursor: pointer; color: #ececec; background: #0a0a0a; border: 1px solid #262626;
  box-shadow: 0 10px 30px rgba(0, 0, 0, .28); font: 500 13px/20px ${FONT}; -webkit-font-smoothing: antialiased;
  animation: rise .18s ease-out; transition: background .12s; }
button:not(.ready) { padding-right: 14px; }
button:hover { background: #1a1a1a; }
button:focus-visible { outline: 2px solid #0a0a0a; outline-offset: 2px; }
.dot { width: 6px; height: 6px; border-radius: 50%; background: #fff; animation: pulse 1.1s ease-in-out infinite alternate; }
.ready .dot { animation: none; }
kbd { padding: 1px 6px; border: 1px solid #333; border-radius: 999px; color: #ececec; background: rgba(255, 255, 255, .06);
  font: 500 11px/16px ${FONT}; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } }
@keyframes pulse { to { opacity: .25; } }
@media (prefers-reduced-motion: reduce) { button, .dot { animation: none; } }
`;

// The instruction box stays in the page's own DOM, slotted into the panel, so
// Gmail's keyboard shortcuts see a real <textarea> and leave typing alone.
// Its placeholder is coloured in extension/content.css.
const INPUT_STYLE = `all: initial; display: block; box-sizing: border-box; width: 100%;
  field-sizing: content; min-height: 22px; max-height: 120px; overflow-y: auto; resize: none;
  font: 15px/22px ${FONT}; color: var(--fg); caret-color: #fff; background: transparent;
  cursor: text; white-space: pre-wrap; overflow-wrap: anywhere; -webkit-font-smoothing: antialiased;`;

// One tap for the replies most email needs. Each is an instruction like a typed one.
const QUICK = [
  ['Yes', 'Reply yes to what they ask.'],
  ['Decline politely', 'Decline politely.'],
  ['Ask a question', 'Reply with one short question about what they need.'],
  ['Propose times', 'Propose two or three times to talk, each as [day and time] for me to fill in.'],
];
// The same when the writer sent the latest message and is waiting to hear back.
const WAITING = [
  ['Follow up', FOLLOW_UP],
  ['One-line nudge', 'Write a one-line follow-up that brings my last message back to their attention.'],
  ['Propose times', QUICK[3][1]],
];

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

// A 16-unit line drawing in the current text colour.
function icon(d, solid = false) {
  const make = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const svg = make('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' });
  if (solid) svg.append(make('path', { d, fill: 'currentColor' }));
  else svg.append(make('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.25, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return svg;
}
// One turn of a Greek key.
// The mark: the horns of Crete, filled.
const HORNS = 'M1.5 2.35C2.47 7.55 4.75 9.82 8 9.82C11.25 9.82 13.53 7.55 14.5 2.35C14.18 10.47 11.9 13.72 8 13.72C4.1 13.72 1.83 10.47 1.5 2.35Z';
const SLIDERS = 'M2 5h6m4 0h2M2 11h2m4 0h6M12 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM8 11a2 2 0 1 1-4 0 2 2 0 0 1 4 0z';
const CROSS = 'M4 4l8 8m0-8l-8 8';
const CLIP = 'M10.5 4.75 5.9 9.35a1.25 1.25 0 0 0 1.77 1.77l4.95-4.95a2.5 2.5 0 0 0-3.54-3.54L4.13 7.58a3.75 3.75 0 0 0 5.3 5.3l3.82-3.82';
const MIC = 'M6 4a2 2 0 0 1 4 0v3.5a2 2 0 0 1-4 0zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5';

// A [what is needed] the model left for the writer to fill in, not a [link](url).
const BLANKS = new RegExp(`(${BLANK.source})`, 'g');

// A small square of an attached image. A canvas, since Gmail's page may not
// allow data: images.
function thumbnail(data) {
  const canvas = el('canvas', { width: 44, height: 44 });
  canvas.setAttribute('aria-hidden', 'true');
  const binary = atob(data.slice(data.indexOf(',') + 1));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  createImageBitmap(new Blob([bytes])).then(
    (bitmap) => {
      const side = Math.min(bitmap.width, bitmap.height);
      canvas.getContext('2d').drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 44, 44);
      bitmap.close();
    },
    () => {},
  );
  return canvas;
}

// "4.2 s · 1.3¢": how long the model took and what OpenRouter charged.
function describeMeta(meta) {
  if (!meta) return '';
  const parts = [];
  if (Number.isFinite(meta.ms)) parts.push(`${(meta.ms / 1000).toFixed(1)} s`);
  if (Number.isFinite(meta.cost)) {
    const cents = meta.cost * 100;
    parts.push(meta.cost === 0 ? 'free' : cents >= 100 ? `$${meta.cost.toFixed(2)}` : `${cents.toFixed(cents < 1 ? 2 : 1)}¢`);
  }
  return parts.join(' · ');
}

// Messages to the worker. One sent from a copy left behind by an extension
// reload has nowhere to go; the next request says so.
function tell(msg) {
  try {
    chrome.runtime.sendMessage(msg)?.catch?.(() => {});
  } catch {
    // Reloaded under this tab.
  }
}

// A question for the worker. No answer, as after a reload, counts as no.
async function ask(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch {
    return null;
  }
}

// One request to the model, streamed through the worker. The panel and Ready
// on Reply both start them; whoever shows one sets job.watch. `build` gives the
// request, and may first expand the thread.
function startJob(build) {
  const job = { status: 'loading', text: '', result: '', meta: null, problem: null, shortcut: '', port: null, watcher: null };
  const emit = (type) => job.watcher?.(type);
  const end = (status, problem = null) => {
    if (job.status !== 'loading') return;
    job.status = status; // done | error | off | cancelled
    job.problem = problem;
    const port = job.port;
    job.port = null;
    port?.disconnect();
    emit(status);
  };
  job.cancel = () => end('cancelled');
  job.watch = (watcher) => {
    job.watcher = watcher;
  };
  Promise.resolve()
    .then(build)
    .then(
      (request) => {
        if (job.status !== 'loading') return;
        let port;
        try {
          port = chrome.runtime.connect({ name: 'edit' });
        } catch {
          end('error', { message: 'The extension was updated. Refresh this tab.' });
          return;
        }
        job.port = port;
        port.onMessage.addListener((msg) => {
          if (job.port !== port) return;
          if (msg.type === 'start') {
            job.shortcut = msg.shortcut || '';
            emit('start');
          } else if (msg.type === 'delta') {
            job.text += msg.text;
            emit('delta');
          } else if (msg.type === 'off') {
            end('off');
          } else if (msg.type === 'error') {
            end('error', { message: msg.message, code: msg.code });
          } else if (msg.type === 'done') {
            if (!msg.text) {
              end('error', { message: 'Nothing came back. Try again.' });
              return;
            }
            job.result = msg.text;
            job.meta = msg.meta ?? null;
            end('done');
          }
        });
        port.onDisconnect.addListener(() => {
          if (job.port !== port) return;
          job.port = null;
          // Chrome stopping the worker is worth a retry; a reloaded extension is not.
          end('error', {
            message: chrome.runtime?.id ? 'Lost contact with Rhada. Try again.' : 'The extension was updated. Refresh this tab.',
          });
        });
        port.postMessage(request);
      },
      (err) => end('error', { message: String(err?.message || err) }),
    );
  return job;
}

let panel = null;
// Where the writer dragged the panel, kept for the next one on this page.
let spot = null;

// What the panel last wrote into each draft. Opening it again on that text
// carries on the same conversation instead of polishing its own work, and
// sending it teaches the model how the writer changed it.
const written = new WeakMap();

// The latest reply suggested for a thread: { threadId, turns }. Opening the
// panel on an empty reply to that thread picks it up instead of asking again.
let suggested = null;

let lastBody = null;

// ---- Ready on Reply ---------------------------------------------------------
// A reply box that opens empty on a thread starts its suggestion at once, so
// the panel opens with it written. The worker checks the setting: until it
// says `start`, nothing shows. Typing a reply of your own stops it.

let prefetch = null; // { body, threadId, job }, plus the panel's turns when it handed one over
let panelsOpened = 0;
const tried = new WeakSet();

const pill = (() => {
  let host = null;
  let timer = 0;
  function hide() {
    host?.remove();
    host = null;
    clearInterval(timer);
  }
  function show(ready, shortcut) {
    if (panel) return;
    if (!host) {
      host = el('div');
      host.dataset.rhadaPill = '';
      const button = el('button', { type: 'button' });
      // Clicking keeps the cursor in the reply, so the panel opens on it.
      button.addEventListener('mousedown', (e) => e.preventDefault());
      button.addEventListener('click', () => panel || openPanel(prefetch?.body.isConnected ? prefetch.body : undefined));
      const status = el('div');
      status.setAttribute('role', 'status');
      status.append(button);
      host.attachShadow({ mode: 'open' }).append(el('style', { textContent: PILL_CSS }), status);
      document.documentElement.append(host);
      // A reply that was sent, discarded or left behind takes its note with it.
      timer = setInterval(() => prefetch?.body.isConnected || dropPrefetch(), 1000);
    }
    const button = host.shadowRoot.querySelector('button');
    button.classList.toggle('ready', ready);
    button.replaceChildren(el('span', { className: 'dot' }), ready ? 'Reply ready' : 'Writing a reply…');
    if (ready && shortcut) button.append(el('kbd', { textContent: shortcut }));
    button.title = ready ? 'Open Rhada' : '';
  }
  return { show, hide };
})();

function dropPrefetch() {
  prefetch?.job.cancel();
  prefetch = null;
  pill.hide();
}

async function readyOnReply(body) {
  if (panel || tried.has(body) || !body.isConnected || prefetch?.body === body) return;
  if (readDraft(body).text) {
    tried.add(body);
    return;
  }
  const context = readContext(body);
  if (!context.thread.length) return;
  tried.add(body);
  const threadId = threadKey(context);
  if (isForward(context.subject) || suggested?.threadId === threadId) return;
  // With the setting off or no key saved, it does nothing, not even Expand all.
  const opened = panelsOpened;
  if (!(await ask({ type: 'ready-on-reply' }))) return;
  // A panel opened (and maybe closed) meanwhile is the writer's answer.
  if (panel || opened !== panelsOpened || !body.isConnected || readDraft(body).text) return;
  dropPrefetch();
  const job = startJob(async () => {
    await expandThread(body);
    // Discarded while the thread opened: there is nothing to write for.
    if (!body.isConnected) throw new Error('The reply was closed.');
    return { ...readContext(body), draft: '', turns: [], instruction: '', prefetch: true };
  });
  const mine = { body, threadId, job };
  prefetch = mine;
  job.watch((type) => {
    if (prefetch !== mine) return;
    if (type === 'start') pill.show(false, job.shortcut);
    else if (type === 'delta') body.isConnected || dropPrefetch();
    else if (type === 'done') {
      suggested = { threadId, turns: [{ instruction: '', result: job.result, meta: job.meta }] };
      pill.show(true, job.shortcut);
    } else dropPrefetch();
  });
}

const READY_AFTER = 1000;

function onFocus(e) {
  const body = e.target instanceof Element ? e.target.closest(BODY) : null;
  if (!body) return;
  lastBody = body;
  // A panel with no draft takes the one clicked into, once the cursor has landed.
  const waiting = panel;
  if (waiting && !waiting.onDraft && (waiting.idle || readContext(body).thread.length)) {
    setTimeout(() => panel === waiting && body.isConnected && moveTo(body), 0);
    return;
  }
  // Gmail fills in the reply's subject and recipients as the box opens. The
  // wait also lets a writer who starts typing at once skip it: a request,
  // once sent, is billed in full even if stopped (Bedrock cannot cancel).
  setTimeout(() => readyOnReply(body), READY_AFTER);
}

// Outside Gmail: the box clicked into last, and a waiting panel moves onto it.
function onFieldFocus(e) {
  const field = fieldOf(e.composedPath()[0]);
  if (!field) return;
  lastBody = field;
  const waiting = panel;
  if (waiting && !waiting.onDraft) setTimeout(() => panel === waiting && field.isConnected && moveTo(field), 0);
}

function onInput(e) {
  if (!prefetch || !(e.target instanceof Element) || e.target.closest(BODY) !== prefetch.body) return;
  if (readDraft(prefetch.body).text) dropPrefetch();
}

// ---- Learn from edits ---------------------------------------------------------
// Sending a draft the panel wrote tells the worker what the panel wrote and
// what went out. The worker keeps the pair only if the writer changed more
// than the [blanks], and only once the box closes. The send itself is never
// held up or changed.

const SENT_WITHIN = 5000;
// Schedule send first asks when: the box closes once a time is picked.
const SCHEDULED_WITHIN = 120_000;
// The box whose "More send options" menu was opened last.
let scheduling = null;

function onSend(e) {
  if (!(e.target instanceof Element)) return;
  const pressed = (selector) =>
    (e.type === 'mouseup' && e.button === 0) || ((e.key === 'Enter' || e.key === ' ') && e.type === 'keydown')
      ? e.target.closest(selector)
      : null;
  const more = pressed(MORE_SEND);
  if (more) scheduling = bodyOf(more);
  let body = null;
  let within = SENT_WITHIN;
  if (pressed(SEND)) {
    body = bodyOf(pressed(SEND));
  } else if (pressed(SCHEDULE)) {
    body = scheduling?.isConnected ? scheduling : null;
    within = SCHEDULED_WITHIN;
  } else if (e.type === 'keydown' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    body = e.target.closest(BODY);
  }
  const wrote = body && written.get(body);
  if (!wrote || wrote.sending) return;
  // Learn only once the box closes: Gmail refuses some sends and leaves the
  // box open, and a drag that ends on Send sends nothing.
  wrote.sending = true;
  const after = readDraft(body).text;
  const started = Date.now();
  const timer = setInterval(() => {
    if (!body.isConnected || !body.getClientRects().length) {
      clearInterval(timer);
      written.delete(body);
      tell({ type: 'learn', before: wrote.text, after });
    } else if (Date.now() - started > within) {
      clearInterval(timer);
      wrote.sending = false;
    }
  }, 200);
}

// ---- The panel ------------------------------------------------------------------

// The draft to work on: the one with the cursor. Without one, on a thread
// it is a reply to that thread or none, never a draft docked beside it.
function findBody() {
  if (!IN_GMAIL) return focusedField() ?? (lastBody?.isConnected ? lastBody : null);
  const active = document.activeElement?.closest?.(BODY);
  if (active) return active;
  const last = lastBody?.isConnected ? lastBody : null;
  const all = [...document.querySelectorAll(BODY)];
  if (readOpenThread()) return [last, ...all].find((body) => body && readContext(body).thread.length) ?? null;
  return last ?? (all.length === 1 ? all[0] : null);
}

function openPanel(body = findBody()) {
  pill.hide();
  const draft = body ? readBox(body) : { text: '', blocked: false, lossy: false };
  // With no draft open, a thread on screen is enough to suggest a reply.
  const context = !IN_GMAIL ? (body ? pageContext() : null) : body ? readContext(body) : readOpenThread();
  const threadId = context ? threadKey(context) : '';
  // One conversation, for a template test: a mail thread, or the page's address elsewhere.
  const threadKeyHere = IN_GMAIL ? threadId : location.href.split('#')[0];
  const earlier = body ? written.get(body) : null;
  const resumed = earlier?.text === draft.text;
  // A forward is not a reply: it never takes or leaves a suggested reply.
  const forward = Boolean(body) && isForward(context?.subject ?? '');
  // Still being written for this box (Ready on Reply, or a panel that moved
  // here): show it as it arrives. A finished one is picked up through
  // `suggested`; a later thread's reply may have replaced that, and then
  // this box asks again.
  const handed =
    !resumed && !forward && !draft.text && prefetch?.body === body && prefetch.threadId === threadId && prefetch.job.status === 'loading'
      ? prefetch
      : null;
  const live = handed?.job ?? null;
  const carried = !live && !resumed && !forward && !draft.text && threadId && suggested?.threadId === threadId ? suggested : null;
  panelsOpened += 1;
  // A box the panel opened on never starts Ready on Reply later, even after Esc.
  if (body) tried.add(body);
  if (body && prefetch?.body === body) {
    if (!live) prefetch.job.cancel();
    prefetch = null;
  }
  // Where the cursor was in the draft, to put it back on Esc.
  const selection = getSelection();
  const caret = body && selection.rangeCount && body.contains(selection.getRangeAt(0).startContainer) ? selection.getRangeAt(0).cloneRange() : null;
  const state = {
    status: carried ? 'done' : context ? 'idle' : 'nobody', // idle | loading | done | nobody
    // The draft as it was before any edit, and every finished edit since:
    // { instruction, result, meta }. Each request sends all of it.
    original: resumed ? earlier.original : draft.text,
    turns: [...(resumed ? earlier.turns : carried ? carried.turns : (handed?.turns ?? []))],
    // The version on screen, ready to replace the draft.
    result: carried ? carried.turns.at(-1).result : (handed?.result ?? ''),
    meta: carried ? carried.turns.at(-1).meta : (handed?.meta ?? null),
    problem: null, // { message, code } while the last request has failed
    lastInstruction: '',
    // Files waiting to go with the next request: { name, attachment, ready },
    // where attachment is null while the file is read.
    pending: [],
    lastFiles: [], // the attachments of the last request, back in the box if it fails
    fileProblem: null,
    writeFailed: false,
    draftChanged: false, // the draft was edited while the panel was open
    job: null,
  };
  // A reply to the thread on screen gets one-tap replies.
  const replying = Boolean(context?.thread.length) && !state.original && !forward;

  const host = el('div');
  host.dataset.draftEditor = '';
  const input = el('textarea', { slot: 'input', rows: 1 });
  input.setAttribute('aria-label', 'Instruction');
  input.setAttribute('style', INPUT_STYLE);

  const notice = el('div', { className: 'notice', hidden: true });
  notice.setAttribute('role', 'alert');
  const out = el('div', { className: 'out' });
  out.setAttribute('aria-live', 'polite');
  const note = el('div', { className: 'note', hidden: true });
  const hint = el('span', { className: 'hint' });
  const meta = el('span', { className: 'meta', title: 'How long it took, and what OpenRouter charged' });
  const second = el('button', { type: 'button', hidden: true });
  const primary = el('button', { type: 'button', className: 'primary', textContent: 'Replace draft', hidden: true });
  const iconButton = (label, drawing) => {
    const button = el('button', { type: 'button', className: 'icon', title: label });
    button.setAttribute('aria-label', label);
    button.append(icon(drawing));
    return button;
  };
  const micButton = iconButton('Speak', MIC);
  const attachButton = iconButton('Attach a file', CLIP);
  const picker = el('input', { type: 'file', multiple: true, hidden: true, accept: 'image/*,.pdf,.docx,.xlsx,.txt,.csv,.tsv,.md,.json' });
  const files = el('div', { className: 'files', hidden: true });
  const optionsButton = iconButton('Options', SLIDERS);
  const closeButton = iconButton('Close', CROSS);
  const mark = icon(HORNS, true);
  mark.setAttribute('class', 'mark');

  // Outside Gmail the text around the box goes along, unless the writer turned it off for the site.
  const site = !IN_GMAIL && body ? context.page.site : '';
  let pageOn = false;
  const pageChip = el('button', { type: 'button', className: 'chip', textContent: 'Read this page', hidden: !site });
  pageChip.title = `Sends the text around this box with each request. Turning it off is remembered for ${site}.`;
  pageChip.setAttribute('aria-pressed', 'false');
  const setPage = (on) => {
    pageOn = on;
    pageChip.setAttribute('aria-pressed', String(on));
    guessSoon();
  };
  pageChip.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'set-page-site', site, on: !pageOn }).catch(() => {});
    setPage(!pageOn);
    input.focus();
  });
  const chips = el('div', { className: 'chips', hidden: !replying && !site });
  if (site) chips.append(pageChip);
  for (const [label, instruction] of context?.thread.at(-1)?.mine ? WAITING : QUICK) {
    const chip = el('button', { type: 'button', className: 'chip', textContent: label, hidden: !replying });
    chip.addEventListener('click', () => {
      dictation.cancel();
      run(instruction);
      input.focus();
    });
    chips.append(chip);
  }
  // The writer's saved templates, in a menu. Before anything is written, a
  // small request guesses which one fits, or none, and the menu shows it, so
  // Enter's template is known. Picking another only changes the menu: Enter runs.
  // Auto, where the model picks as it writes, is left only when the guess fails.
  let templateMode = 'auto';
  let templateList = [];
  let touched = false; // the writer picked in the menu: no guess replaces it
  let templateChanged = false; // picked after a version was written
  let autoOption = null;
  let guessing = null;
  let guessSeq = 0;
  let guessTimer = 0;
  const labelAuto = () => {
    if (!autoOption) return;
    autoOption.textContent = guessing ? 'Picking a template…' : state.meta?.template ? `Auto: ${state.meta.template}` : 'Template: Auto';
    autoOption.hidden = templateMode !== 'auto';
  };
  const templateMenu = el('select', { className: 'menu', hidden: true });
  templateMenu.setAttribute('aria-label', 'Template');
  templateMenu.title = 'Template';
  const showMode = () => {
    templateMenu.value = templateMode;
    labelAuto();
  };
  // Guesses again with what is there now: the thread, the page, the draft, the
  // words typed and the files. Only before the first version, and only while
  // the menu is still the guess.
  function guess() {
    clearTimeout(guessTimer);
    guessTimer = 0;
    if (!templateList.length || touched || state.turns.length || state.job) return Promise.resolve();
    const seq = ++guessSeq;
    const files = state.pending.filter((entry) => entry.attachment?.kind === 'text').map((entry) => entry.attachment);
    const asked = gather(input.value.trim(), files).then((ctx) => chrome.runtime.sendMessage({ type: 'guess-template', context: ctx }));
    guessing = asked
      .then(
        (name) => {
          if (seq !== guessSeq || touched || !host.isConnected) return;
          const index = typeof name === 'string' ? templateList.findIndex((t) => t.name === name) : -1;
          templateMode = name === '' ? 'none' : index >= 0 ? String(index) : 'auto';
          // A template being tested shows the version this email gets.
          if (index >= 0 && versions(templateList[index]).length > 1) {
            templateMode = `${index}:A`;
            return chrome.runtime.sendMessage({ type: 'variant-pick', template: name, key: threadKeyHere }).then((label) => {
              if (seq === guessSeq && !touched && label) templateMode = `${index}:${label}`;
            }, () => {});
          }
        },
        () => {
          if (seq === guessSeq && !touched) templateMode = 'auto';
        },
      )
      .finally(() => {
        if (seq !== guessSeq) return;
        guessing = null;
        if (host.isConnected) showMode();
      });
    labelAuto();
    return guessing;
  }
  const guessSoon = () => {
    if (!templateList.length || touched || state.turns.length) return;
    clearTimeout(guessTimer);
    guessTimer = setTimeout(guess, 700);
  };
  // Enter waits for a guess that is due or on its way.
  const guessed = () => (guessTimer ? guess() : guessing ?? Promise.resolve());
  function showTemplates(templates) {
    if (!host.isConnected || !Array.isArray(templates) || !templates.length) return;
    templateList = templates;
    const option = (value, label) => el('option', { value, textContent: label });
    autoOption = option('auto', 'Template: Auto');
    templateMenu.append(
      autoOption,
      option('none', 'No template'),
      ...templates.flatMap((template, i) => {
        const all = versions(template);
        return all.length > 1 ? all.map((v) => option(`${i}:${v.label}`, `${template.name} · ${v.label}`)) : [option(String(i), template.name)];
      }),
      option('edit', 'Edit templates…'),
    );
    templateMenu.addEventListener('change', () => {
      const value = templateMenu.value;
      if (value === 'edit') {
        showMode();
        chrome.runtime.sendMessage({ type: 'open-options' }).catch(() => {});
        return;
      }
      touched = true;
      clearTimeout(guessTimer);
      guessTimer = 0;
      guessSeq += 1;
      guessing = null;
      templateMode = value;
      if (state.turns.length) templateChanged = true;
      showMode();
      render();
      input.focus();
    });
    templateMenu.hidden = false;
    labelAuto();
    chips.prepend(templateMenu);
    chips.hidden = false;
  }

  const top = el('div', { className: 'top' });
  top.append(mark, el('slot', { name: 'input' }), attachButton, micButton, optionsButton, picker);
  const foot = el('div', { className: 'foot' });
  foot.append(hint, meta, second, primary);
  const card = el('div', { className: 'card' });
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', 'Edit draft');
  const side = el('div', { className: 'side' });
  side.append(top, files, chips, notice, note);
  const result = el('div', { className: 'result' });
  result.append(out, foot);
  closeButton.classList.add('close');
  card.append(side, result, closeButton);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.append(el('style', { textContent: CSS }), card);

  // Speech goes into the box, never straight to the model.
  const names = [...(context?.to ?? []), ...(context?.thread ?? []).map((m) => m.from)].map((n) => n.replace(/\s*<[^>]*>\s*$/, ''));
  const dictation = createDictation({
    lang: navigator.language || 'en-US',
    names,
    getText: () => input.value,
    setText: (text) => {
      input.value = text;
    },
    onUpdate: () => render(),
  });

  // The result as it will look in the draft.
  function show(text) {
    out.replaceChildren(textToNodes(text));
    for (const link of out.querySelectorAll('a')) Object.assign(link, { target: '_blank', rel: 'noopener noreferrer' });
    // Blanks stand out here only. The draft gets them as plain text.
    const walker = document.createTreeWalker(out, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) if (BLANK.test(walker.currentNode.data)) texts.push(walker.currentNode);
    for (const node of texts) {
      node.replaceWith(...node.data.split(BLANKS).map((part, i) => (i % 2 ? el('mark', { textContent: part, title: 'Answer this' }) : part)));
    }
  }
  // Clicking a blank starts its answer in the box: "Role title: ".
  out.addEventListener('click', (e) => {
    const blank = e.target instanceof Element && e.target.closest('mark');
    if (!blank || state.status !== 'done') return;
    const typed = input.value.trimEnd();
    input.value = `${typed}${typed ? '\n' : ''}${blank.textContent.slice(1, -1)}: `;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });

  const key = (name) => el('kbd', { textContent: name });

  function render() {
    const { status, problem } = state;
    const ready = status === 'done';
    const locked = !body || draft.blocked || state.writeFailed;
    const fix = problem?.code === 'settings';
    card.classList.toggle('loading', status === 'loading');
    card.classList.toggle('split', status === 'loading' || ready || out.hasChildNodes());
    out.setAttribute('aria-busy', String(status === 'loading'));

    const message =
      status === 'nobody' ? (IN_GMAIL ? 'Click into a draft.' : 'Click into a text box.') : (problem?.message ?? state.fileProblem ?? dictation.problem ?? '');
    // An alert is read out each time its text is set.
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !notice.textContent;
    notice.classList.toggle('error', Boolean(problem || state.fileProblem));
    attachButton.hidden = status === 'nobody';
    attachButton.disabled = state.pending.length >= MAX_FILES;

    primary.hidden = !ready;
    primary.disabled = locked;
    second.hidden = !ready && !fix;
    second.textContent = fix ? 'Open Options' : 'Copy';
    // When the fix is in Options, that is the one thing to do next.
    second.classList.toggle('primary', fix && !ready);
    meta.textContent = ready && !problem ? describeMeta(state.meta) : '';
    labelAuto();
    meta.hidden = !meta.textContent;

    const voice = dictation.state;
    micButton.hidden = voice === 'hidden' || status === 'nobody';
    micButton.disabled = voice === 'preparing';
    micButton.classList.toggle('listening', voice === 'listening');
    const speak = voice === 'listening' ? 'Stop speaking' : voice === 'preparing' ? 'Setting up voice' : 'Speak';
    micButton.title = speak;
    micButton.setAttribute('aria-label', speak);

    const closes = [key('Esc'), ' closes'];
    if (voice === 'listening') hint.replaceChildren('Listening… · ', key('Enter'), ' runs it');
    else if (status === 'loading') hint.replaceChildren('Working… · ', ...closes);
    else if (status === 'nobody') hint.replaceChildren(...closes);
    else if (problem) hint.replaceChildren(key('Enter'), ' tries again · ', ...closes);
    // A file dragged in from Finder or Chrome's downloads leaves the keys
    // there: a page can't take them back, so the hint says to click first.
    else if (state.pending.length && !document.hasFocus()) hint.replaceChildren('Click here, then ', key('Enter'), ' runs it · ', ...closes);
    else if (!ready || state.pending.length) hint.replaceChildren(key('Enter'), ' runs it · ', ...closes);
    else if (locked) hint.replaceChildren(...closes);
    else hint.replaceChildren(key('Enter'), ' replaces the draft · ', ...closes);

    const about = [];
    if (ready) {
      if (!body) about.push('To write it in, open a reply and click into it.');
      else if (state.writeFailed) about.push('Could not write into this draft. Copy the text instead.');
      else if (state.draftChanged) about.push('The draft changed while this was open, so it was kept. Replace again to write over it.');
      else if (draft.blocked) about.push('This draft has an image or table, so replacing is off. Copy the text instead.');
      else if (draft.lossy) about.push('Only links, bold and lists are kept. Other formatting in this draft will be lost.');
      if (BLANK.test(state.result)) about.push('Type what goes in the [brackets], or fill them in before you send.');
    }
    note.textContent = about.join(' ');
    note.hidden = !about.length;

    if (!state.original && !state.turns.length && !context?.thread.length) input.placeholder = 'Say what to write';
    else if (ready && BLANK.test(state.result)) input.placeholder = 'Answer the [brackets], or ask for a change';
    else if (state.turns.length > 1 || resumed || carried) input.placeholder = 'Ask for another change';
    else input.placeholder = 'Ask for a change, e.g. shorter, warmer, more direct';
  }

  // Files for the next request, each with a way to take it off.
  function showFiles() {
    files.replaceChildren(
      ...state.pending.map((entry) => {
        const { name, attachment } = entry;
        const item = el('div', { className: 'file', title: attachment ? name : `Reading ${name}…` });
        item.classList.toggle('reading', !attachment);
        if (attachment?.kind === 'image') {
          item.classList.add('image');
          item.append(thumbnail(attachment.data));
        }
        const remove = iconButton(`Remove ${name}`, CROSS);
        remove.addEventListener('click', () => {
          state.pending = state.pending.filter((other) => other !== entry);
          state.fileProblem = null;
          showFiles();
          render();
          input.focus();
        });
        item.append(el('span', { textContent: name }), remove);
        return item;
      }),
    );
    files.hidden = !state.pending.length;
  }

  // Read here, as they are added. Word and Excel never leave as files.
  function addFiles(list) {
    state.fileProblem = null;
    for (const file of list) {
      if (state.pending.length >= MAX_FILES) {
        state.fileProblem = `Attach up to ${MAX_FILES} files at a time.`;
        break;
      }
      const entry = { name: file.name || 'Pasted image', attachment: null, ready: null };
      entry.ready = readAttachment(file).then(
        (attachment) => {
          entry.attachment = attachment;
          entry.name = attachment.name;
        },
        (err) => {
          if (!state.pending.includes(entry)) return;
          state.pending = state.pending.filter((other) => other !== entry);
          state.fileProblem = err instanceof FileProblem ? err.message : `${entry.name} can't be read.`;
        },
      ).then(() => {
        if (!host.isConnected) return;
        showFiles();
        render();
        guessSoon();
      });
      state.pending.push(entry);
    }
    showFiles();
    render();
  }

  // The files waiting, once read, for the request about to start.
  function takeFiles() {
    const taken = state.pending.filter((entry) => entry.attachment).map((entry) => entry.attachment);
    state.pending = [];
    showFiles();
    return taken;
  }

  // A failed change costs nothing: the last full version comes back into view
  // and the instruction goes back into the box, selected, ready to resend.
  function fail(message, code) {
    state.job = null;
    state.problem = { message, code };
    state.status = state.result ? 'done' : 'idle';
    out.classList.remove('stale');
    if (state.result) show(state.result);
    else out.replaceChildren();
    if (state.lastInstruction && !input.value) {
      input.value = state.lastInstruction;
      input.select();
    }
    if (state.lastFiles.length && !state.pending.length) {
      state.pending = state.lastFiles.map((attachment) => ({ name: attachment.name, attachment, ready: null }));
      showFiles();
    }
    render();
  }

  // Shows a request as it streams in, and keeps it once it finishes.
  function follow(job, instruction, attachments = []) {
    if (state.job !== job) state.job?.cancel();
    state.job = job;
    state.lastInstruction = instruction;
    state.lastFiles = attachments;
    state.fileProblem = null;
    state.status = 'loading';
    state.problem = null;
    // The last version stays in view, dimmed, until the new one starts to arrive.
    out.classList.add('stale');
    if (job.text) {
      out.classList.remove('stale');
      show(job.text);
    }
    render();
    job.watch((type) => {
      if (state.job !== job) return;
      if (type === 'delta') {
        out.classList.remove('stale');
        show(job.text);
      } else if (type === 'done') {
        state.job = null;
        state.turns.push({ instruction, attachments, result: job.result, meta: job.meta });
        state.lastFiles = [];
        if (!state.original && !forward && threadId) suggested = { threadId, turns: [...state.turns] };
        state.result = job.result;
        state.meta = job.meta;
        state.status = 'done';
        out.classList.remove('stale');
        show(job.result);
        render();
      } else if (type === 'error') {
        fail(job.problem.message, job.problem.code);
      } else if (type === 'off') {
        // Ready on Reply was turned off as it started: ask now instead.
        run(instruction, attachments);
      }
    });
  }

  // Older messages are expanded and read once, before the first request.
  let reading = null;
  let seen = null;
  // The template version the menu shows: { template, version, tested }.
  function pickedTemplate() {
    if (templateMode === 'auto' || templateMode === 'none') return null;
    const [index, label] = templateMode.split(':');
    const template = templateList[Number(index)];
    if (!template) return null;
    const all = versions(template);
    return { template, version: all.find((v) => v.label === label) ?? all[0], tested: all.length > 1 };
  }
  // An email leaving the panel with a tested template counts as sent once per thread.
  function logSend() {
    const used = state.turns.flatMap((turn) => turn.attachments ?? []).findLast((f) => f.kind === 'template' && f.label);
    if (!used || !seen) return;
    tell({ type: 'variant-sent', send: { template: used.name, label: used.label, key: seen.key, theirs: seen.theirs, lines: seen.lines, own: lineHashes(state.result) } });
  }
  async function gather(instruction, attachments) {
    if (context.thread.length) {
      reading ??= expandThread(body).then(() => {
        const now = body ? (body.isConnected ? readContext(body) : null) : readOpenThread();
        const same = body || (now && threadKey(now) === threadId);
        if (now && same && now.thread.length > context.thread.length) context.thread = now.thread;
      });
      await reading;
    }
    const onPage = pageOn && body.isConnected ? readPage(body) : '';
    // What the thread looks like now, for telling later whether they answered.
    seen = {
      key: threadKeyHere,
      theirs: IN_GMAIL && context.thread.length ? context.thread.filter((m) => !m.mine).length : null,
      lines: onPage ? lineHashes(onPage) : null,
    };
    if (seen.theirs !== null || seen.lines) tell({ type: 'variant-check', seen });
    const turns = [...state.turns];
    return { ...context, onPage, templateMode: templateMode === 'none' ? 'none' : 'auto', draft: state.original, turns, instruction, attachments };
  }

  // The template in the menu goes with the first request, and with the next
  // one after it is changed.
  function run(instruction, attachments = takeFiles()) {
    const picked = pickedTemplate();
    const first = !state.turns.length;
    if (picked && (first || templateChanged) && !attachments.some((f) => f.kind === 'template')) {
      const { template, version, tested } = picked;
      attachments = [...attachments, { name: template.name, kind: 'template', text: version.text, ...(tested && { label: version.label }) }];
    }
    if (!instruction && templateChanged && !first) instruction = picked ? `Write it with my "${picked.template.name}" template.` : 'Write it in your own structure, without a template.';
    templateChanged = false;
    follow(startJob(() => gather(instruction, attachments)), instruction, attachments);
  }

  let replacing = false;
  async function replace() {
    if (!body || draft.blocked || state.writeFailed || replacing) return;
    const now = readBox(body);
    // A draft that changed is kept the first time; replacing again writes over it.
    if (now.text !== draft.text || now.blocked !== draft.blocked) {
      draft.text = now.text;
      draft.blocked = now.blocked;
      state.draftChanged = true;
      render();
      input.focus();
      return;
    }
    replacing = true;
    const wrote = IN_GMAIL ? replaceDraft(body, state.result) : await replaceField(body, state.result);
    replacing = false;
    if (!host.isConnected) return;
    if (wrote) {
      logSend();
      written.set(body, { text: readBox(body).text, original: state.original, turns: state.turns });
      if (suggested?.threadId === threadId) suggested = null;
      close({ refocus: false });
      return;
    }
    // Keep the result on screen so it can still be copied.
    state.writeFailed = true;
    render();
    input.focus();
  }

  async function submit() {
    // Enter while speaking waits for the last words, then runs them.
    if (dictation.state === 'listening' && (await dictation.finish()) === null) return;
    if (dictation.state === 'preparing') dictation.cancel();
    if (!host.isConnected) return;
    // A file still being read goes with this request, so wait for it.
    if (state.pending.some((entry) => !entry.attachment)) {
      await Promise.all(state.pending.map((entry) => entry.ready));
      if (!host.isConnected) return;
    }
    if (!state.turns.length && !state.job) {
      await guessed();
      if (!host.isConnected) return;
    }
    const instruction = input.value.trim();
    if (instruction || state.pending.length) {
      input.value = '';
      run(instruction);
    } else if (state.problem) {
      run(state.lastInstruction);
    } else if (state.status === 'idle' && !state.turns.length && (draft.text || context.thread.length || pageOn)) {
      // Enter with nothing typed: the first pass on the draft, or a suggested reply.
      run('');
    } else if (state.status === 'done' && templateChanged) {
      run('');
    } else if (state.status === 'done') {
      replace();
    }
  }

  // Keys pressed in the panel never reach Gmail's shortcut handlers.
  function onKey(e) {
    if (!e.composedPath().includes(host)) return;
    e.stopPropagation();
    if (e.type !== 'keydown' || e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      // Tab goes round the panel. Past its edge, keys would reach Gmail.
      const stops = [input, attachButton, micButton, optionsButton, closeButton, ...files.querySelectorAll('button'), ...chips.querySelectorAll('button'), second, primary].filter(
        (stop) => stop.isConnected && !stop.disabled && stop.getClientRects().length,
      );
      const at = stops.indexOf(e.composedPath()[0]);
      const next = e.shiftKey ? (at <= 0 ? stops.at(-1) : null) : at === stops.length - 1 || at < 0 ? stops[0] : null;
      if (next) {
        e.preventDefault();
        next.focus();
      }
    } else if (e.key === 'Enter' && !e.shiftKey && e.target === input) {
      e.preventDefault();
      submit();
    }
    // The key that closed the panel is released over the draft: hide that keyup too.
    if (!host.isConnected) {
      window.addEventListener('keyup', (up) => up.key === e.key && up.stopPropagation(), { capture: true, once: true });
    }
  }
  const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];
  // Back in this window with files waiting, the keys go to the box again.
  function onWindowFocus(e) {
    if (e.target !== window || !host.isConnected) return;
    if (e.type === 'focus' && state.pending.length) input.focus({ preventScroll: true });
    render();
  }

  function close({ refocus = true } = {}) {
    state.job?.cancel();
    state.job = null;
    dictation.cancel();
    for (const type of KEY_EVENTS) window.removeEventListener(type, onKey, true);
    window.removeEventListener('blur', onWindowFocus);
    window.removeEventListener('focus', onWindowFocus);
    host.remove();
    panel = null;
    if (!refocus || !body?.isConnected) return;
    body.focus();
    if (caret && body.contains(caret.startContainer)) {
      selection.removeAllRanges();
      selection.addRange(caret);
    }
  }

  primary.addEventListener('click', replace);
  closeButton.addEventListener('click', () => close());
  optionsButton.addEventListener('click', () => tell({ type: 'open-options' }));
  micButton.addEventListener('click', () => {
    dictation.toggle();
    input.focus();
  });
  attachButton.addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    addFiles([...picker.files]);
    picker.value = '';
    input.focus();
  });
  // A pasted screenshot or file joins the request instead of the text.
  input.addEventListener('paste', (e) => {
    const pasted = [...(e.clipboardData?.files ?? [])];
    if (!pasted.length || state.status === 'nobody') return;
    e.preventDefault();
    addFiles(pasted);
  });
  // Files dropped on the panel stay with it. Gmail never sees the drop.
  const carriesFiles = (e) => e.dataTransfer?.types.includes('Files');
  for (const type of ['dragenter', 'dragover']) {
    card.addEventListener(type, (e) => {
      if (!carriesFiles(e) || state.status === 'nobody') return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      card.classList.add('dropping');
    });
  }
  card.addEventListener('dragleave', (e) => {
    if (!card.contains(e.relatedTarget)) card.classList.remove('dropping');
  });
  card.addEventListener('drop', (e) => {
    card.classList.remove('dropping');
    if (!carriesFiles(e) || state.status === 'nobody') return;
    e.preventDefault();
    e.stopPropagation();
    addFiles([...e.dataTransfer.files]);
    input.focus();
  });
  // Typing while speaking stops listening and keeps both.
  input.addEventListener('input', () => {
    guessSoon();
    if (dictation.state === 'listening' || dictation.state === 'preparing') dictation.cancel();
    else dictation.clearProblem();
  });
  second.addEventListener('click', async () => {
    if (state.problem?.code === 'settings') {
      tell({ type: 'open-options' });
      return;
    }
    // Rich text, so links and bold survive a paste into Gmail.
    const blob = (type, data) => new Blob([data], { type });
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/html': blob('text/html', textToHtml(state.result)), 'text/plain': blob('text/plain', state.result) }),
      ]);
      second.textContent = 'Copied';
      logSend();
    } catch {
      second.textContent = 'Could not copy';
    }
    input.focus();
    setTimeout(() => {
      if (state.status === 'done' && !state.problem) second.textContent = 'Copy';
    }, 1500);
  });

  // A click on the panel that selects nothing keeps typing, and Enter, in the box.
  card.addEventListener('click', (e) => {
    const target = e.composedPath()[0];
    if (target instanceof Element && target.closest('button, a, select, textarea, mark')) return;
    if (!String(getSelection()).trim()) input.focus({ preventScroll: true });
  });

  // Dragging any empty part of the panel moves it, inside the window: not a
  // control, not the email's text (so it can still be selected), not a scrollbar.
  const place = ({ left, top }) => {
    const box = host.getBoundingClientRect();
    host.style.left = `${Math.min(Math.max(0, left), innerWidth - box.width)}px`;
    host.style.top = `${Math.min(Math.max(0, top), innerHeight - 48)}px`;
    host.style.bottom = 'auto';
    host.style.transform = 'none';
  };
  const grabs = (e) => {
    const target = e.composedPath()[0];
    if (e.button !== 0 || !(target instanceof Element)) return false;
    if (target.closest('button, a, select, textarea, input, mark, label')) return false;
    const box = target.getBoundingClientRect();
    if (e.clientX >= box.left + target.clientLeft + target.clientWidth && target.scrollHeight > target.clientHeight) return false;
    const text = target.closest('.out');
    if (!text) return true;
    // In the email only its padding moves the panel.
    const pad = getComputedStyle(text);
    const r = text.getBoundingClientRect();
    return e.clientX < r.left + parseFloat(pad.paddingLeft) || e.clientX > r.right - parseFloat(pad.paddingRight)
      || e.clientY < r.top + parseFloat(pad.paddingTop) || e.clientY > r.bottom - parseFloat(pad.paddingBottom);
  };
  card.addEventListener('pointerdown', (e) => {
    if (!grabs(e)) return;
    e.preventDefault();
    const box = host.getBoundingClientRect();
    const from = { x: e.clientX - box.left, y: e.clientY - box.top };
    card.setPointerCapture(e.pointerId);
    card.classList.add('moving');
    const move = (m) => place({ left: m.clientX - from.x, top: m.clientY - from.y });
    const stop = () => {
      card.removeEventListener('pointermove', move);
      card.classList.remove('moving');
      const now = host.getBoundingClientRect();
      spot = { left: now.left, top: now.top };
      input.focus({ preventScroll: true });
    };
    card.addEventListener('pointermove', move);
    card.addEventListener('lostpointercapture', stop, { once: true });
  });

  for (const type of KEY_EVENTS) window.addEventListener(type, onKey, true);
  window.addEventListener('blur', onWindowFocus);
  window.addEventListener('focus', onWindowFocus);
  document.documentElement.append(host);
  // It opens at the top of the window, out of the way of the thread, and stays
  // there: only the writer moves it.
  if (spot) place(spot);
  panel = {
    close,
    onDraft: Boolean(body),
    // Nothing on screen to work on: it waits for a draft.
    idle: state.status === 'nobody',
    // A suggestion still being written for the thread, to hand to its reply box.
    handOff() {
      if (state.status !== 'loading' || state.original || !threadId || !state.job) return null;
      const { job, turns, lastInstruction: instruction, lastFiles: attachments, result, meta } = state;
      state.job = null;
      return { job, threadId, turns: [...turns], instruction, attachments, result, meta };
    },
  };

  if (state.status === 'nobody') {
    render();
    closeButton.focus();
    return;
  }
  host.append(input);
  input.focus();
  if (carried) show(state.result);
  if (live) {
    if (state.result) show(state.result);
    follow(live, handed.instruction ?? '', handed.attachments ?? []);
  }
  // Nothing runs until Enter: every request is paid for, used or not.
  else render();
  chrome.runtime.sendMessage({ type: 'templates' }).then((templates) => {
    showTemplates(templates);
    guess();
  }, () => {});
  if (site) {
    chrome.runtime.sendMessage({ type: 'page-site', site }).then(
      (on) => on && host.isConnected && setPage(true),
      () => {},
    );
  }
}

function onMessage(msg) {
  if (msg?.type !== 'toggle') return;
  if (!panel) {
    openPanel();
    return;
  }
  // Pressed again from a draft, a panel that had none moves onto it, and
  // takes along a suggestion it was still writing: it is not paid for twice.
  const move = !panel.onDraft && findBody();
  if (move) moveTo(move);
  else panel.close();
}

function moveTo(body) {
  const running = !readBox(body).text ? panel.handOff() : null;
  panel.close();
  if (running) {
    prefetch?.job.cancel();
    prefetch = { body, ...running };
  }
  openPanel(body);
}

// One live copy per tab. Chrome adds one as Gmail loads, and the toolbar
// button adds one to a tab that was open before. A copy left from before an
// extension reload can no longer reach the extension, so it gives way: the
// next time anything happens in the page, it takes away its panel and its
// listeners, and only a working copy answers.
const live = () => Boolean(chrome.runtime?.id);
const listeners = [];
function listen(target, type, handler) {
  const guarded = (e) => (live() ? handler(e) : retire());
  target.addEventListener(type, guarded, true);
  listeners.push([target, type, guarded]);
}
function retire() {
  for (const [target, type, handler] of listeners.splice(0)) target.removeEventListener(type, handler, true);
  // The extension is gone, so cancelling its request may throw: the panel goes regardless.
  try {
    panel?.close({ refocus: false });
  } catch {
    document.querySelectorAll('[data-draft-editor]').forEach((host) => host.remove());
  }
  panel = null;
  pill.hide();
}
if (!globalThis.rhadaLive?.()) {
  globalThis.rhadaLive = live;
  if (IN_GMAIL) {
    listen(document, 'focusin', onFocus);
    listen(document, 'input', onInput);
    listen(window, 'mouseup', onSend);
    listen(window, 'keydown', onSend);
  } else {
    listen(document, 'focusin', onFieldFocus);
    // A dead copy's panel also goes at the first click or key, wherever it lands.
    listen(window, 'pointerdown', () => {});
    listen(window, 'keydown', () => {});
  }
  chrome.runtime.onMessage.addListener(onMessage);
}
