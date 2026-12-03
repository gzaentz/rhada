import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeStats, lineHashes, markReplies, pickVersion, recordSend, variantStats, versions } from '../src/variants.js';
import { normalizeTemplates } from '../src/settings.js';

const share = { name: 'Share', text: 'A text', variants: [{ label: 'B', text: 'B text' }, { label: 'C', text: 'C text', paused: true }] };

test('versions rotate to the one sent least, a thread keeps its version, and paused ones sit out', () => {
  assert.deepEqual(versions(share).map((v) => v.label), ['A', 'B']);
  let log = [];
  assert.equal(pickVersion(share, log, 't1').label, 'A');
  log = recordSend(log, { template: 'Share', label: 'A', key: 't1' });
  assert.equal(pickVersion(share, log, 't2').label, 'B');
  assert.equal(pickVersion(share, log, 't1').label, 'A', 'the same thread gets the same version');
  log = recordSend(log, { template: 'Share', label: 'B', key: 't2' });
  assert.equal(pickVersion(share, log, 't3').label, 'A');
  // Another template's sends do not count.
  log = recordSend(log, { template: 'Other', label: 'A', key: 't4' });
  assert.equal(pickVersion(share, log, 't5').label, 'A');
  assert.equal(pickVersion({ name: 'Plain', text: 'x' }, log, 't6').label, 'A');
});

test('a thread counts once, and replies are read from their message count or new lines on the page', () => {
  let log = recordSend([], { template: 'Share', label: 'A', key: 'mail', theirs: 1 });
  log = recordSend(log, { template: 'Share', label: 'A', key: 'mail', theirs: 1 });
  assert.equal(log.length, 1, 'copying again in the same thread is one send');
  assert.equal(markReplies(log, { key: 'mail', theirs: 1 }), log, 'nothing new');
  assert.equal(markReplies(log, { key: 'mail', theirs: 2 })[0].replied, true);

  const page = 'Dana Lee 9:12 AM\nCould you send over a few accounts that look like ours?\nSend';
  const sent = 'Hey Dana, ran Acme through Leadpoet and found these three accounts for you.';
  log = recordSend([], { template: 'Share', label: 'B', key: 'https://inbox/x', lines: lineHashes(page), own: lineHashes(sent) });
  // My own email showing up on the page, and short UI lines, are not an answer.
  const afterSend = `${page}\n${sent}\nToday\nSeen`;
  assert.equal(markReplies(log, { key: 'https://inbox/x', lines: lineHashes(afterSend) })[0].replied, false);
  const answered = `${afterSend}\nThese look great, can we talk on Tuesday afternoon?`;
  assert.equal(markReplies(log, { key: 'https://inbox/x', lines: lineHashes(answered) })[0].replied, true);
  assert.equal(markReplies(log, { key: 'https://inbox/other', lines: lineHashes(answered) })[0].replied, false, 'another thread');
});

test('stats per version, with too few sends said so', () => {
  let log = [];
  for (let i = 0; i < 30; i++) log = recordSend(log, { template: 'Share', label: 'A', key: `a${i}`, theirs: 0 });
  for (let i = 0; i < 9; i++) log = markReplies(log, { key: `a${i}`, theirs: 1 });
  log = recordSend(log, { template: 'Share', label: 'B', key: 'b1' });
  const stats = variantStats(log);
  assert.deepEqual(stats.Share.A, { sent: 30, replied: 9 });
  assert.equal(describeStats(stats.Share.A), '30 sent · 9 replied · 30%');
  assert.equal(describeStats(stats.Share.B), '1 sent · 0 replied · too few to tell');
  assert.equal(describeStats(undefined), 'Not sent yet');
});

test('saved variants are cleaned: lettered B to F, empty ones dropped, plain strings read', () => {
  const [t] = normalizeTemplates([{ name: 'Share', text: 'A', variants: ['Second', { label: 'b', text: 'Third' }, { text: ' ' }, { label: 'D', text: 'Fourth', paused: 1 }] }]);
  assert.deepEqual(t.variants, [{ label: 'B', text: 'Second' }, { label: 'C', text: 'Third' }, { label: 'D', text: 'Fourth', paused: true }]);
  assert.equal('variants' in normalizeTemplates([{ name: 'Plain', text: 'x' }])[0], false);
});
