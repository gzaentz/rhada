// A/B/C testing for templates. A template's text is version A; its variants
// are B, C and on. Each email written with one is logged when it leaves the
// panel (Replace draft or Copy), and counts as replied once Rhada sees a newer
// message from the other person in the same thread. Everything stays in the
// extension's own storage: labels, a thread key, counts and line hashes, never
// email text.

export const LOG_KEY = 'variantLog';
export const LOG_KEPT = 2000;
// Below this many sends a version's reply rate says too little to compare.
export const ENOUGH = 30;

// The versions in rotation, A first.
export function versions(template) {
  return [{ label: 'A', text: template.text }, ...(template.variants ?? []).filter((v) => !v.paused)];
}

const mine = (entry, template) => entry.template === template;

// The version to write next: the one this thread already got, so a later
// email in it matches, else the one sent least, ties to the earliest letter.
export function pickVersion(template, log = [], key = '') {
  const all = versions(template);
  if (all.length < 2) return all[0];
  const before = key && log.findLast((e) => mine(e, template.name) && e.key === key);
  const same = before && all.find((v) => v.label === before.label);
  if (same) return same;
  const sent = (label) => log.filter((e) => mine(e, template.name) && e.label === label).length;
  return all.reduce((best, v) => (sent(v.label) < sent(best.label) ? v : best));
}

// A short, stable hash of each line long enough to be a message, not a
// button or a time: how a page's conversation is compared without keeping it.
const MESSAGE_LINE = 25;
export function lineHashes(text = '') {
  const hashes = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    if (line.length < MESSAGE_LINE) continue;
    let h = 5381;
    for (let i = 0; i < line.length; i++) h = ((h * 33) ^ line.charCodeAt(i)) >>> 0;
    hashes.add(h.toString(36));
  }
  return [...hashes];
}

// One send per thread and template: rewriting or copying again in the same
// thread is still the same test. `theirs` counts the other person's messages
// in a mail thread; `lines` hashes the page around a box on another site, and
// `own` the email's own lines, so it is not mistaken for their answer.
export function recordSend(log = [], { template, label, key, at = Date.now(), theirs = null, lines = null, own = [] }) {
  if (!template || !label) return log;
  if (key && log.some((e) => mine(e, template) && e.key === key)) return log;
  return [...log, { template, label, key, at, theirs, lines, own, replied: false }].slice(-LOG_KEPT);
}

// Marks this thread's sends replied when the thread now holds more of their
// messages, or the page shows a message line that was not there at the send
// and is not from the email itself.
export function markReplies(log = [], { key, theirs = null, lines = null, at = Date.now() }) {
  if (!key) return log;
  let changed = false;
  const next = log.map((e) => {
    if (e.replied || e.key !== key) return e;
    const more = theirs !== null && e.theirs !== null && theirs > e.theirs;
    const before = new Set([...(e.lines ?? []), ...(e.own ?? [])]);
    const fresh = Boolean(lines && e.lines) && lines.some((h) => !before.has(h));
    if (!more && !fresh) return e;
    changed = true;
    return { ...e, replied: true, repliedAt: at };
  });
  return changed ? next : log;
}

// Sent and replied per template and version.
export function variantStats(log = []) {
  const stats = {};
  for (const e of log) {
    const row = ((stats[e.template] ??= {})[e.label] ??= { sent: 0, replied: 0 });
    row.sent += 1;
    if (e.replied) row.replied += 1;
  }
  return stats;
}

// "41 sent · 12 replied · 29%", or "too few to tell" below ENOUGH sends.
export function describeStats(row) {
  if (!row?.sent) return 'Not sent yet';
  const base = `${row.sent} sent · ${row.replied} replied`;
  return row.sent < ENOUGH ? `${base} · too few to tell` : `${base} · ${Math.round((100 * row.replied) / row.sent)}%`;
}
