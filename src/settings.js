export const DEFAULTS = {
  openRouterKey: '',
  // Any model ID from openrouter.ai/models.
  model: 'deepseek/deepseek-v4.1-flash-1214',

  // The writer's own words, sent with every edit. All of it is editable in Options.
  // Who they are and what they write about. Optional.
  about: '',
  // Ends every email, in place of any other closing such as a template's.
  signoff: '',
  // What an edit must keep and what it may change.
  principles: [
    'Keep my meaning, facts, names, numbers, dates, links and commitments.',
    'Never add a fact, promise or detail that is not in the draft, the thread or my instruction.',
    'Write in the language of the draft.',
    'Keep my greeting and sign-off unless I ask otherwise.',
  ].join('\n'),
  // How they write.
  rules: 'Plain English. Short sentences. Friendly and direct. No filler, no hype.',
  // What their edits have taught, updated after each changed email they send. Editable.
  lessons: '',
  // Links, prices, plans and codes the writer reuses, to fill an email's blanks.
  facts: '',
  // Message structures to write with: [{ name, when, text, variants? }]. Older versions
  // kept one text with a "# Name" line before each.
  templates: [],
  // The edit that runs when the panel opens on a draft with text.
  defaultInstruction:
    'Polish this draft: fix typos and grammar, tighten it, and keep my meaning and voice.',
  // The reply it suggests when the panel opens on an empty reply, or on a thread
  // with no reply open. When the writer sent the latest message it writes a follow-up instead.
  replyInstruction: 'Write my reply to the latest message in the thread. Answer what it asks, briefly.',

  // Start writing a reply as soon as a reply box opens, so it is ready when the panel opens.
  replyOnOpen: false,
  // Keep how the writer changed the panel's text before sending, and show the model the latest few.
  learnFromEdits: true,
};

export const FLAGS = ['replyOnOpen', 'learnFromEdits'];

// The writer's changes to the panel's text, newest last: { before, after, at }.
export const EDITS_KEY = 'edits';
export const EDITS_KEPT = 20;
export const EDITS_SENT = 5;

const cleanText = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 4000);

// The saved templates, cleaned: named, with text, at most 12. A template's
// text is version A; `variants` (only when it has any) are B to F, each with
// its own text, kept by letter so its results stay its own, and paused ones
// left out of rotation.
export function normalizeTemplates(saved) {
  const list = typeof saved === 'string' ? parseTemplates(saved) : Array.isArray(saved) ? saved : [];
  return list
    .map((t) => {
      const variants = normalizeVariants(t?.variants);
      return {
        name: String(t?.name ?? '').trim().slice(0, 40),
        when: String(t?.when ?? '').trim().slice(0, 300),
        text: cleanText(t?.text),
        ...(variants.length && { variants }),
      };
    })
    .filter((t) => t.name && t.text)
    .slice(0, 12);
}

const LETTERS = ['B', 'C', 'D', 'E', 'F'];
function normalizeVariants(list) {
  const used = new Set();
  const variants = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const v = typeof raw === 'string' ? { text: raw } : raw;
    const text = cleanText(v?.text);
    if (!text) continue;
    let label = String(v?.label ?? '').trim().toUpperCase();
    if (!LETTERS.includes(label) || used.has(label)) label = LETTERS.find((l) => !used.has(l));
    if (!label) break;
    used.add(label);
    variants.push({ label, text, ...(v?.paused && { paused: true }) });
  }
  return variants.sort((a, b) => a.label.localeCompare(b.label));
}

// Templates from a file join the saved ones. A saved one with the same name
// stays as the writer last edited it.
export function addTemplates(saved, incoming) {
  const have = normalizeTemplates(saved);
  const names = new Set(have.map((t) => t.name));
  return normalizeTemplates([...have, ...normalizeTemplates(incoming).filter((t) => !names.has(t.name))]);
}

// What a templates.local.json adds: a list of templates, or { templates, facts }.
// Facts and templates the writer has not changed since the previous version of
// the file follow the file: its new text, its new versions, and its removals.
// What they typed or edited stays.
export function fromLocalFile(saved, file, previous) {
  const read = (text) => {
    const data = text ? JSON.parse(text) : null;
    return Array.isArray(data)
      ? { templates: data, facts: '', lessons: '' }
      : { templates: data?.templates ?? [], facts: String(data?.facts ?? '').trim(), lessons: String(data?.lessons ?? '').trim() };
  };
  const now = read(file);
  const before = previous ? read(previous) : { templates: [], facts: '', lessons: '' };
  const facts = String(saved.facts ?? '').trim();
  const sameText = (a, b) => a.when === b.when && a.text === b.text;
  const versions = (t) => JSON.stringify(t.variants ?? []);
  const olds = normalizeTemplates(before.templates);
  const fresh = normalizeTemplates(now.templates);
  const kept = normalizeTemplates(saved.templates).flatMap((t) => {
    const old = olds.find((o) => o.name === t.name);
    const next = fresh.find((f) => f.name === t.name);
    if (!old) return [t];
    // One the file dropped goes too, unless the writer made it their own.
    if (!next) return sameText(t, old) && versions(t) === versions(old) ? [] : [t];
    const body = sameText(t, old) ? next : t;
    // Versions under test follow the file when it changes them and the writer
    // has none of their own, or left the file's as they were.
    const fromFile = versions(next) !== versions(old) && (!t.variants || versions(t) === versions(old));
    const variants = fromFile ? next.variants : t.variants;
    return [{ name: t.name, when: body.when, text: body.text, ...(variants?.length && { variants }) }];
  });
  return {
    templates: addTemplates(kept, now.templates),
    ...(now.facts && (!facts || facts === before.facts) && { facts: now.facts }),
    // Rhada rewrites lessons as it learns, so the file's lessons win only when
    // the file brings new ones; learning then goes on from them.
    ...(now.lessons && now.lessons !== before.lessons && { lessons: now.lessons }),
  };
}

// "# Name" lines start each template; text before the first is ignored.
function parseTemplates(text = '') {
  const templates = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = line.match(/^#\s+(.+?)\s*$/);
    if (heading) templates.push({ name: heading[1].slice(0, 40), lines: [] });
    else templates.at(-1)?.lines.push(line);
  }
  return templates
    .map(({ name, lines }) => ({ name, text: lines.join('\n').trim() }));
}

export async function loadSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export async function loadEdits() {
  const { [EDITS_KEY]: edits = [] } = await chrome.storage.local.get(EDITS_KEY);
  return edits;
}
