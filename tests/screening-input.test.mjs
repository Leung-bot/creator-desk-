import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYouTubeInput, parseYouTubeList } from '../public/screening-input.mjs';
import { ScreeningError, RUN_STATES, CANDIDATE_STAGES, VERDICTS, REVIEW_ACTIONS, POLICY } from '../lib/screening/contracts.mjs';

test('parses channel IDs without changing case and handles with normalized identity', () => {
  const id = 'UC' + 'Ab'.repeat(11);
  assert.equal(parseYouTubeInput(`https://www.youtube.com/channel/${id}`).value, id);
  const result = parseYouTubeList('https://youtube.com/@Demo/videos\nhttps://www.youtube.com/@demo?x=1');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].value, 'demo');
  assert.equal(result.items[0].key, 'handle:demo');
  assert.equal(parseYouTubeInput('@Demo').value, 'demo');
  assert.equal(result.duplicates, 1);
});

test('accepts one trailing slash on channel and video endpoints', () => {
  const channelId = 'UC' + 'Ab'.repeat(11);
  assert.equal(parseYouTubeInput('https://youtube.com/@demo/').key, 'handle:demo');
  assert.equal(parseYouTubeInput(`https://youtube.com/channel/${channelId}/`).value, channelId);
  for (const url of ['https://youtu.be/abcdefghijk/', 'https://youtube.com/watch/?v=abcdefghijk', 'https://youtube.com/shorts/abcdefghijk/', 'https://youtube.com/live/abcdefghijk/']) {
    assert.equal(parseYouTubeInput(url).key, 'video:abcdefghijk');
  }
});

test('accepts video URL forms and returns stable identity', () => {
  assert.deepEqual(parseYouTubeInput('https://youtu.be/abcdefghijk?t=5'), {kind:'video', value:'abcdefghijk', key:'video:abcdefghijk'});
  for (const url of ['https://youtube.com/watch?v=abcdefghijk','https://youtube.com/shorts/abcdefghijk','https://youtube.com/live/abcdefghijk']) {
    assert.equal(parseYouTubeInput(url).value, 'abcdefghijk');
  }
});

test('rejects deceptive hosts and credentialed URLs as separate row errors', () => {
  const result = parseYouTubeList('https://youtube.com.evil.test/@x\nhttps://u:p@youtube.com/@x');
  assert.equal(result.items.length, 0);
  assert.equal(result.errors.length, 2);
});

test('handles blank rows, preserves original row numbers, and continues after invalid rows', () => {
  const result = parseYouTubeList('\nnope\nhttps://youtu.be/abcdefghijk\n');
  assert.equal(result.items[0].row, 3);
  assert.equal(result.items[0].input, 'https://youtu.be/abcdefghijk');
  assert.deepEqual(result.errors.map(({row}) => row), [2]);
});

test('rejects malformed bare handles and embedded URL whitespace', () => {
  for (const input of ['@bad @good', '@bad/@good', `@${'a'.repeat(161)}@ok`, 'https://youtube.com/@bad\thandle', 'https://youtube.com/@bad\nhandle']) {
    assert.throws(() => parseYouTubeInput(input));
  }
});

test('rejects invalid IDs, unsupported URLs, malformed encoding, and non-HTTP schemes', () => {
  for (const input of ['https://youtube.com/channel/UCshort','https://youtube.com/watch?v=bad','https://youtube.com/@bad%ZZ','ftp://youtube.com/@x','https://youtube.com/playlist?list=abc']) {
    assert.throws(() => parseYouTubeInput(input));
  }
});

test('enforces list input type, character limit, and 1,000 nonempty row limit', () => {
  assert.throws(() => parseYouTubeList(''));
  assert.throws(() => parseYouTubeList('x'.repeat(300001)));
  assert.throws(() => parseYouTubeList(Array(1001).fill('bad').join('\n')));
  assert.throws(() => parseYouTubeList(Array(1002).fill('bad').join('\n')));
  assert.throws(() => parseYouTubeList(null));
});

test('exports shared screening contracts with stable values', () => {
  const error = new ScreeningError('bad_input', 'Bad', 422);
  assert.equal(error.name, 'ScreeningError');
  assert.equal(error.code, 'bad_input');
  assert.equal(error.status, 422);
  assert.deepEqual(RUN_STATES, ['initializing','needs_plan','needs_confirmation','running','paused','batch_complete','complete','config_required','discovering']);
  assert.deepEqual(CANDIDATE_STAGES, ['collect','research','analyze','review','human','invalid','duplicate','expired','failed','unknown_outcome','attached']);
  assert.deepEqual(VERDICTS, ['priority','consider','not_fit','insufficient']);
  assert.deepEqual(REVIEW_ACTIONS, ['ready_for_human','request_evidence','revise_assessment']);
  assert.equal(POLICY.maxInputs, 1000);
  assert.equal(POLICY.evidenceTtlMs, 604800000);
  assert.equal(Object.isFrozen(POLICY), true);
});
