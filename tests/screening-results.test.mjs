import test from 'node:test';
import assert from 'node:assert/strict';
import {
  candidateFreshness, candidateResultGroup, candidateGaps,
  needsGapAcknowledgement, citationMarkup, youtubeSource, renderScreeningResults
} from '../public/screening-results.mjs';
import { createScreeningUI } from '../public/crm-screening.mjs';
import { operate } from '../lib/crm.mjs';
import { withScreeningDb } from './helpers/d1.mjs';
import { seedReadyCandidate } from './helpers/screening-ready.mjs';

const channelId = 'UC' + 'ab'.repeat(11);
const future = '2099-01-01T00:00:00.000Z';
const sourceUrl = 'https://www.youtube.com/watch?v=abcdefghijk';
const ready = (id = 'c1', body = {}, extra = {}) => ({
  id, stage: 'human', version: 4, input_key: '@' + id, channel_id: channelId,
  body: {
    channel: {id: channelId, title: 'Creator ' + id, subscribers: 120000, declaredCountry: 'US'},
    expiresAt: future,
    evidence: {views: {sampleSize: 10, mean: 18000, median: 16000}, docs: [{id: 'video:one', url: sourceUrl, text: 'I tested the speaker outdoors.\r\nIt stayed clear.'}]},
    assessment: {verdict: 'priority', reason: 'Outdoor product tests match the brief.', evidence: [{source_id: 'video:one', quote: 'I tested the speaker outdoors.\nIt stayed clear.'}], missing: []},
    review: {action: 'ready_for_human', requests: []},
    ...body
  },
  ...extra
});
const run = (extra = {}) => ({
  id: 'r1', project_id: 'p1', owner_id: 'u', mode: 'live', version: 1,
  status: 'batch_complete', settings: {rubric_confirmed: true}, active_until: 1,
  total: 1, offset: 0, nextOffset: null, candidates: [ready()], events: [],
  sort: 'recommendation', sortVersion: '1:1:4:0', resultCounts: {priority: 1},
  ...extra
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
};
const settle = () => new Promise(resolve => setImmediate(resolve));

// A small DOM boundary with deterministic timers; requests use the production
// controller, and the integration cases below use the real in-memory service.
function harness(api, role = {id: 'u', role: 'admin'}, projectId = 'p1') {
  const nodes = new Map(), fields = new Map(), jobs = new Map(), calls = [], toasts = [];
  let timerId = 0, refreshed = 0;
  const root = {
    _html: '',
    get innerHTML() {return this._html;},
    set innerHTML(value) {this._html = value; nodes.clear();},
    querySelector(selector) {
      if (fields.has(selector)) return fields.get(selector);
      const match = selector.match(/^\[data-screening-(confirm|detail)="([^"]+)"\]$/);
      if (!match || !this._html.includes(`data-screening-${match[1]}="${match[2]}"`)) return null;
      if (!nodes.has(selector)) nodes.set(selector, {innerHTML: ''});
      return nodes.get(selector);
    }
  };
  globalThis.document = {querySelector: () => root, activeElement: null};
  const ui = createScreeningUI({
    getProject: id => ({id, owner_id: role.role === 'admin' ? 'u' : role.id, name: 'Test project', brief: 'Portable speaker'}),
    getRole: () => role,
    api: async (action, input) => {
      calls.push([action, structuredClone(input)]);
      if (action === 'screening.status') return {youtubeConfigured: true, modelConfigured: true, modelName: 'synthetic-only', batchSize: 20};
      if (action === 'screening.list') return {items: []};
      return api(action, input);
    },
    refreshCRM: async () => {refreshed++;}, toast: value => toasts.push(value),
    setTimer: callback => {jobs.set(++timerId, callback); return timerId;},
    clearTimer: id => jobs.delete(id)
  });
  const click = async (action, id = '') => {
    const target = {dataset: {screeningAction: action, candidate: id}, closest() {return this;}};
    return root.onclick({target, preventDefault() {}});
  };
  return {
    ui, root, calls, jobs, toasts, click,
    get refreshed() {return refreshed;},
    html: () => root.innerHTML + [...nodes.values()].map(node => node.innerHTML).join(''),
    async open(id = 'r1') {await ui.open(projectId); ui.afterRender(); await click('select', id);},
    note(id, value) {
      fields.set(`[data-screening-note="${id}"]`, {value});
      root.oninput({target: {dataset: {screeningNote: id}, value}});
    },
    check(id, value = true) {return root.onchange({target: {dataset: {screeningCheck: id}, checked: value}});},
    choose(id, value) {fields.set(`[data-screening-selection="${id}"]`, {value});},
    reason(id, value) {return root.onchange({target: {dataset: {screeningReason: id}, value}});},
    sort(value) {return root.onchange({target: {dataset: {screeningSort: ''}, value}});},
    submit(id) {return root.onsubmit({target: {dataset: {screeningForm: 'human', candidate: id}}, preventDefault() {}});},
    async step() {
      const first = jobs.entries().next().value;
      assert.ok(first, 'one scheduled step exists'); jobs.delete(first[0]); first[1]();
      await settle();
    }
  };
}

test('business results answer four questions with located original quotes, metrics and audience limits', () => {
  const html = renderScreeningResults(run());
  for (const title of ['先看谁', '为什么值得看', '还缺什么', '下一步做什么']) assert.ok(html.includes(`<h4>${title}</h4>`));
  assert.match(html, /Outdoor product tests match the brief/);
  assert.match(html, /<blockquote>I tested the speaker outdoors\.\nIt stayed clear\./);
  assert.match(html, /查看原文来源/);
  assert.match(html, /频道设置地区：US · 受众地区：未知/);
  assert.match(html, /设置地区不代表受众地区/);
  assert.match(html, /data-screening-action="prepare_attach"/);
  assert.doesNotMatch(html, /data-screening-action="attach"/);
});

test('zero metrics remain zero and missing, hidden or invalid metrics remain unknown', () => {
  const html = renderScreeningResults(run({candidates: [ready('zero', {
    channel: {subscribers: null}, evidence: {views: {sampleSize: 0, mean: 0, median: null}}
  })]}));
  assert.match(html, /订阅数<\/dt><dd>未知/);
  assert.match(html, /有效播放样本<\/dt><dd>0/);
  assert.match(html, /平均播放<\/dt><dd>0/);
  assert.match(html, /中位播放<\/dt><dd>未知/);
  assert.doesNotMatch(renderScreeningResults(run({candidates: [ready('bad', {channel: {subscribers: -1}, evidence: {views: {mean: NaN}}})]})), /<dd>(-1|NaN)/);
});

test('results keep the server page order, including interleaved groups, and do not sort locally', () => {
  const rows = [ready('low', {assessment: {verdict: 'not_fit'}}), ready('high'), ready('middle', {assessment: {verdict: 'consider'}})];
  const html = renderScreeningResults(run({candidates: rows, total: 100, offset: 50, resultCounts: {priority: 62, consider: 12, not_fit: 3}}));
  assert.ok(html.indexOf('data-result-candidate="low"') < html.indexOf('data-result-candidate="high"'));
  assert.ok(html.indexOf('data-result-candidate="high"') < html.indexOf('data-result-candidate="middle"'));
  assert.match(html, /当前展示 51—53 位/);
  assert.match(html, /全任务待人工复核：优先 62 · 备选 12/);
  const position = renderScreeningResults(run({candidates: rows, sort: 'position', resultCounts: undefined}));
  assert.match(position, /以下按当前页展示/);
  assert.doesNotMatch(position, /全任务待人工复核：/);
});

test('transient, rejected and attached candidates do not masquerade as completed recommendations', () => {
  for (const stage of ['collect', 'research', 'analyze', 'review', 'failed', 'unknown_outcome', 'invalid', 'duplicate', 'attached']) {
    const candidate = ready(stage, {}, {stage});
    const group = candidateResultGroup(candidate);
    assert.equal(group, ['collect', 'research', 'analyze', 'review'].includes(stage) ? 'pending' : stage);
    assert.doesNotMatch(renderScreeningResults(run({candidates: [candidate]})), /data-screening-action="prepare_attach"/);
  }
  assert.equal(candidateResultGroup(ready('rejected', {humanDecision: {action: 'reject'}})), 'skipped');
  assert.equal(candidateResultGroup(ready('held', {humanDecision: {action: 'hold'}})), 'held');
  assert.equal(candidateResultGroup(ready('incomplete', {review: {action: 'request_evidence'}})), 'needs_review');
  assert.equal(candidateResultGroup(ready('bad', {errorCode: 'MODEL_OUTPUT_INVALID'})), 'needs_review');
});

test('expiry in any retained snapshot hides old names, metrics, reasons and exact quotes', () => {
  for (const field of ['expiresAt', 'initialSnapshot', 'snapshot']) {
    const body = {channel: {title: 'OLD_PRIVATE_TITLE', subscribers: 987654}, assessment: {verdict: 'priority', reason: 'OLD_REASON', evidence: [{source_id: 'x', quote: 'OLD_QUOTE'}]}, evidence: {docs: [{id: 'x', text: 'OLD_QUOTE', url: sourceUrl}]}};
    body[field] = field === 'expiresAt' ? '2000-01-01T00:00:00Z' : {expiresAt: '2000-01-01T00:00:00Z'};
    const candidate = ready('old', body);
    assert.equal(candidateFreshness(candidate), 'expired');
    const html = renderScreeningResults(run({candidates: [candidate]}));
    assert.doesNotMatch(html, /OLD_PRIVATE_TITLE|OLD_REASON|OLD_QUOTE|987654|prepare_attach/);
    assert.match(html, /资料已过期/);
    assert.match(html, /用原标识新建筛选/);
  }
});

test('missing or malformed freshness is unknown and cannot enable joining', () => {
  for (const expiresAt of [undefined, 'bad-time']) {
    const candidate = ready('unknown', {expiresAt});
    assert.equal(candidateFreshness(candidate), 'unknown');
    const html = renderScreeningResults(run({candidates: [candidate]}));
    assert.match(html, /资料有效期未知/);
    assert.doesNotMatch(html, /prepare_attach/);
  }
});

test('source tags preserve multiple discovery queries without treating recall as proof', () => {
  const html = renderScreeningResults(run({
    discovery: {queries: [{id: 'q1', spec: {q: 'camping speaker'}}, {id: 'q2', spec: {q: 'outdoor audio'}}]},
    candidates: [ready('multi', {discovery: {origins: [{queryId: 'q1', videoUrl: sourceUrl}, {queryId: 'q2', matchedVideoId: '12345678901'}]}})]
  }));
  assert.match(html, />camping speaker<\/a>/); assert.match(html, />outdoor audio<\/a>/);
  assert.match(html, /检索命中是发现线索，不是匹配结论的引用证据/);
  assert.match(renderScreeningResults(run()), /来源：手动导入/);
});

test('existing CRM and partial checkpoint links retain project context without claiming a completed association', () => {
  const html = renderScreeningResults(run({project_id: 'p /x', candidates: [ready('existing', {discovery: {crm: {alreadyInCrm: true, creatorIds: ['c /1', 'c?2']}}, attach: {creator_id: 'checkpoint', completed: false}})]}));
  assert.match(html, /href="#creator\/c%20%2F1\?project=p%20%2Fx"/);
  assert.match(html, /href="#creator\/c%3F2\?project=p%20%2Fx"/);
  assert.match(html, /href="#creator\/checkpoint\?project=p%20%2Fx"/);
  assert.match(html, /召回时匹配到团队档案，加入前仍会重新核验/);
  assert.doesNotMatch(html, /查看项目跟进|data-result-group="attached"/);
  const attached = renderScreeningResults(run({candidates: [ready('done', {attach: {creator_id: 'existing', completed: true}}, {stage: 'attached'})]}));
  assert.match(attached, /href="#project\/p1\/creators"/);
  assert.doesNotMatch(attached, /prepare_attach/);
});

test('citations require an exact located quote, normalize CRLF, escape text and validate source URLs', () => {
  const docs = [{id: 'good', text: 'Alpha\r\n<title> Beta', url: sourceUrl}];
  const html = citationMarkup([{source_id: 'good', quote: 'Alpha\n<title>'}], docs);
  assert.match(html, /Alpha\n&lt;title&gt;/); assert.doesNotMatch(html, /<title>/);
  assert.match(html, /rel="noopener noreferrer"/);
  for (const citation of [{source_id: 'missing', quote: 'Alpha'}, {source_id: 'good', quote: 'fabricated quote'}]) {
    const result = citationMarkup([citation], docs);
    assert.match(result, /未能在当前原文中核对/);
    assert.doesNotMatch(result, /<blockquote>|fabricated quote/);
  }
  assert.equal(citationMarkup([{source_id: 'good', quote: '  '}], docs), '');
  for (const url of ['javascript:alert(1)', 'https://youtube.com.evil.test/watch?v=abcdefghijk', 'https://user:pass@youtube.com/watch?v=abcdefghijk', 'https://youtube.com/redirect?q=https://evil.test', 'https://youtube.com/watch?v=bad']) {
    assert.doesNotMatch(youtubeSource(url, '<source>'), /<a |<source>/);
  }
});

test('untrusted result content is escaped and demo or viewers have no join controls', () => {
  const bad = ready('safe', {channel: {title: '<img src=x onerror=alert(1)>'}, assessment: {verdict: 'priority', reason: '<script>bad</script>', missing: ['<iframe>']}});
  const html = renderScreeningResults(run({candidates: [bad]}));
  assert.doesNotMatch(html, /<img|<script|<iframe/); assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(renderScreeningResults(run({mode: 'demo'})), /prepare_attach|href="https:/);
  assert.doesNotMatch(renderScreeningResults(run(), {readOnly: true}), /prepare_attach|prepare_reject|prepare_retry/);
});

test('gap acknowledgement covers actual missing items and unfinished review, not just verdict labels', () => {
  const candidate = ready('gaps', {research: {missing: [' Audience ', '']}, assessment: {verdict: 'consider', missing: ['Audience', 'Rates']}, review: {action: 'ready_for_human', requests: ['Rates']}});
  assert.deepEqual(candidateGaps(candidate), ['Audience', 'Rates']);
  assert.equal(needsGapAcknowledgement(candidate), true);
  assert.equal(needsGapAcknowledgement(ready()), false);
  assert.equal(needsGapAcknowledgement(ready('stop', {stopReason: 'Review budget reached'})), true);
});

test('an off-page candidate is pinned by ID without altering the server page order', () => {
  const html = renderScreeningResults(run({candidates: [ready('page2')], offset: 50}), {focusCandidate: ready('pinned')});
  assert.match(html, /正在复核的达人（当前页之外）/);
  assert.equal((html.match(/data-result-candidate="pinned"/g) ?? []).length, 1);
  const same = renderScreeningResults(run(), {focusCandidate: ready()});
  assert.equal((same.match(/data-result-candidate="c1"/g) ?? []).length, 1);
});

test('controller uses server recommendation pages and sort tokens, then resets to page one when order changes', async () => {
  let snapshot = run({nextOffset: 50, total: 75});
  const h = harness((action, input) => {
    if (action === 'screening.get') {
      snapshot = {...snapshot, sort: input.sort, offset: input.offset, candidates: [ready(input.offset ? 'page2' : 'first')]};
      if (input.sort === 'position') delete snapshot.resultCounts;
    }
    return snapshot;
  });
  try {
    await h.open();
    assert.deepEqual(h.calls.find(([a]) => a === 'screening.get')[1], {run_id: 'r1', sort: 'recommendation', offset: 0});
    await h.click('next');
    assert.equal(h.calls.at(-1)[1].offset, 50); assert.equal(h.calls.at(-1)[1].sort_version, '1:1:4:0');
    assert.match(h.html(), /Creator page2/);
    await h.sort('position');
    assert.deepEqual(h.calls.at(-1)[1], {run_id: 'r1', offset: 0, sort: 'position'});
    assert.match(h.html(), /排序已切换，已返回第一页/);
    assert.match(h.html(), /以下按当前页展示/);
  } finally {h.ui.leave();}
});

test('a dynamic ranking reset preserves an off-page confirmation and its note by candidate ID', async () => {
  let gets = 0;
  const h = harness((action, input) => {
    assert.equal(action, 'screening.get'); gets++;
    if (gets < 3) return run({...input.candidate_id ? {candidate: ready(input.candidate_id)} : {}, nextOffset: 50, total: 70});
    return run({version: 2, sortVersion: '2:70:5:0', listUpdated: true, offset: 0, candidates: [ready('other')], candidate: ready('c1'), total: 70});
  });
  try {
    await h.open(); await h.click('prepare_attach', 'c1'); h.note('c1', 'KEEP off-page note');
    await h.click('next');
    const input = h.calls.at(-1)[1];
    assert.equal(input.candidate_id, 'c1'); assert.equal(input.offset, 50);
    assert.match(h.html(), /结果已更新，列表已回到第一页/);
    assert.match(h.html(), /正在复核的达人（当前页之外）/);
    assert.match(h.html(), /KEEP off-page note/);
    assert.match(h.html(), /data-screening-form="human" data-candidate="c1"/);
    h.note('c1', ''); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
  } finally {h.ui.leave();}
});

test('switching result order waits for the single running step and ignores its stale display response', async () => {
  const pending = deferred(); let changed = false;
  const h = harness((action, input) => {
    if (action === 'screening.advance') return pending.promise;
    return run({status: 'running', sort: input.sort, candidates: [ready(changed ? 'new-order' : 'first')]});
  });
  try {
    await h.open(); await h.click('continue'); await h.step();
    assert.equal(h.calls.filter(([a]) => a === 'screening.advance').length, 1);
    changed = true; const sorting = h.sort('position'); await settle();
    assert.equal(h.calls.filter(([a]) => a === 'screening.get').length, 1);
    pending.resolve(run({status: 'running', version: 2, candidates: [ready('STALE-STEP')]}));
    await sorting;
    assert.match(h.html(), /Creator new-order/); assert.doesNotMatch(h.html(), /Creator STALE-STEP/);
    assert.equal(h.jobs.size, 0);
  } finally {h.ui.leave();}
});

test('off-page evidence and its note remain attached to the requested ID after a dynamic reset', async () => {
  let gets = 0;
  const event = {id: 'old-event', candidate_id: 'c1', kind: 'model', summary: {model: 'saved-model', reason: 'Saved original review'}, created_at: '2026-11-01'};
  const h = harness(() => {
    gets++;
    if (gets === 1) return run({nextOffset: 50, total: 70});
    if (gets === 2) return run({nextOffset: 50, total: 70, candidate: ready(), candidateEvents: [event]});
    return run({version: 2, listUpdated: true, sortVersion: '2:70:9:0', candidates: [ready('other')], candidate: ready('c1', {}, {version: 5}), candidateEvents: [], events: [], total: 70});
  });
  try {
    await h.open(); await h.click('evidence', 'c1'); h.note('c1', 'Keep evidence note for c1');
    await h.click('next');
    assert.equal(h.calls.at(-1)[1].candidate_id, 'c1');
    assert.match(h.html(), /正在复核的达人（当前页之外）/);
    assert.match(h.html(), /Keep evidence note for c1/);
    assert.match(h.html(), /Saved original review/);
    assert.match(h.html(), /data-screening-note="c1"/);
    assert.doesNotMatch(h.html(), /data-screening-note="other"/);
  } finally {h.ui.leave();}
});

test('compact preparation waits for the running step, refreshes versions and stops automatic processing', async () => {
  const pending = deferred(); let gets = 0;
  const h = harness(action => {
    if (action === 'screening.advance') return pending.promise;
    gets++; return run({status: 'running', version: gets, candidate: gets > 1 ? ready('c1', {}, {version: 8}) : undefined});
  });
  try {
    await h.open(); await h.click('continue'); await h.step();
    const opening = h.click('prepare_attach', 'c1'); await settle();
    assert.equal(gets, 1);
    pending.resolve(run({status: 'running', version: 2})); await opening;
    assert.equal(gets, 2); assert.equal(h.jobs.size, 0);
    assert.match(h.html(), /确认加入本项目/);
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
    await h.click('continue'); assert.equal(h.jobs.size, 0);
  } finally {h.ui.leave();}
});

test('compact joining requires a note and missing-evidence acknowledgement before sending IDs only', async () => {
  const c = ready('c1', {research: {missing: ['Audience geography']}});
  let snapshot = run({candidates: [c], candidate: c});
  const h = harness((action, input) => {
    if (action === 'screening.attach') {
      assert.deepEqual(input, {run_id: 'r1', version: 1, candidate_id: 'c1', candidate_version: 4, note: 'Ask for audience report', acknowledge_gaps: true});
      snapshot = run({version: 2, candidates: [ready('c1', {attach: {creator_id: 'saved', completed: true}}, {stage: 'attached'})]});
      return {creator_id: 'saved', project_id: 'p1', link_id: 'link1'};
    }
    return snapshot;
  });
  try {
    await h.open(); await h.click('prepare_attach', 'c1'); await h.submit('another-id'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
    h.note('c1', 'Ask for audience report'); await h.submit('c1');
    assert.match(h.html(), /请确认资料缺口/);
    await h.check('ack-c1'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 1);
    assert.equal(h.refreshed, 1); assert.deepEqual(h.toasts, ['已关联到项目']);
    assert.match(h.html(), /#creator\/saved\?project=p1/); assert.doesNotMatch(h.html(), /data-screening-form="human"/);
  } finally {h.ui.leave();}
});

test('multiple-match selection is explicit, DNC failure keeps the human note and never replays approval', async () => {
  let attempts = 0;
  const matches = [{id: 'existing-1', name: 'First'}, {id: 'existing-2', name: 'Second'}];
  const h = harness(action => {
    if (action === 'screening.attach') {
      attempts++;
      if (attempts === 1) return {needs_selection: true, matches};
      throw Object.assign(Error('此频道的团队档案已标记不再联系。'), {code: 'DO_NOT_CONTACT'});
    }
    return run({candidate: ready()});
  });
  try {
    await h.open(); await h.click('prepare_attach', 'c1'); h.note('c1', 'Keep this explanation');
    await h.submit('c1'); assert.match(h.html(), /选择本次核验匹配到的已有档案/);
    await h.submit('c1'); assert.equal(attempts, 1);
    h.choose('c1', 'existing-2'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').at(-1)[1].existing_creator_id, 'existing-2');
    assert.match(h.html(), /不再联系/); assert.match(h.html(), /Keep this explanation/);
    assert.equal(h.refreshed, 0); assert.equal(attempts, 2); assert.equal(h.jobs.size, 0);
  } finally {h.ui.leave();}
});

test('an attachment checkpoint error refreshes versions and exposes the saved profile without claiming completion', async () => {
  let snapshot = run({candidate: ready()});
  const h = harness(action => {
    if (action === 'screening.attach') {
      const c = ready('c1', {attach: {creator_id: 'checkpoint', completed: false}}, {version: 7});
      snapshot = run({version: 3, candidates: [c], candidate: c});
      throw Object.assign(Error('Link checkpoint interrupted'), {code: 'SCREENING_FAILED'});
    }
    return snapshot;
  });
  try {
    await h.open(); await h.click('prepare_attach', 'c1'); h.note('c1', 'Keep checkpoint note'); await h.submit('c1');
    assert.match(h.html(), /#creator\/checkpoint\?project=p1/);
    assert.match(h.html(), /Keep checkpoint note/); assert.doesNotMatch(h.html(), /查看项目跟进/);
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 1); assert.equal(h.refreshed, 0);
    assert.equal(h.calls.at(-1)[0], 'screening.get');
  } finally {h.ui.leave();}
});

test('skip uses a chosen editable reason, remains task-local and leaves no join recommendation', async () => {
  let snapshot = run({candidate: ready()});
  const h = harness((action, input) => {
    if (action === 'screening.decide') {
      assert.equal(input.decision, 'reject'); assert.equal(input.note, '本轮不安排合作');
      assert.equal(input.sort, 'recommendation'); assert.equal(input.candidate_id, 'c1');
      assert.ok(!Object.hasOwn(input, 'do_not_contact'));
      snapshot = run({version: 2, candidates: [ready('c1', {humanDecision: {action: 'reject', note: input.note}})], resultCounts: {skipped: 1}});
    }
    return snapshot;
  });
  try {
    await h.open(); await h.click('prepare_reject', 'c1'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.decide').length, 0);
    await h.reason('c1', '本轮不安排合作'); await h.submit('c1');
    assert.match(h.html(), /data-result-group="skipped"/);
    assert.match(h.html(), /不会把这位达人标记为团队/);
    assert.doesNotMatch(h.html(), /prepare_attach/); assert.equal(h.refreshed, 0);
  } finally {h.ui.leave();}
});

test('unknown-outcome recovery consumes explicit permission and then resumes the normal workflow', async () => {
  const unknown = ready('c1', {retryable: true}, {stage: 'unknown_outcome'});
  let snapshot = run({status: 'paused', candidates: [unknown], candidate: unknown});
  const h = harness((action, input) => {
    if (action === 'screening.retry') {
      assert.equal(input.confirm_unknown, true);
      snapshot = run({status: 'paused', version: 2, candidates: [ready('c1', {}, {stage: 'research'})]});
    }
    if (action === 'screening.resume') snapshot = {...snapshot, status: 'running', version: 3};
    return snapshot;
  });
  try {
    await h.open(); await h.click('prepare_retry', 'c1'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.retry').length, 0);
    await h.check('retry-c1'); await h.submit('c1');
    assert.equal(h.calls.filter(([a]) => a === 'screening.retry').length, 1);
    assert.equal(h.calls.filter(([a]) => a === 'screening.resume').length, 1);
    assert.equal(h.jobs.size, 1);
  } finally {h.ui.leave();}
});

test('expired focused evidence is scrubbed, its confirmation closes and no attachment is sent', async () => {
  let expired = false;
  const h = harness(() => {
    const c = expired ? ready('c1', {expiresAt: '2000-01-01', channel: {title: 'DO_NOT_RENDER'}, assessment: {reason: 'OLD_REASON', verdict: 'priority'}}) : ready();
    return run({candidates: [c], candidate: c, version: expired ? 2 : 1});
  });
  try {
    await h.open(); await h.click('prepare_attach', 'c1'); h.note('c1', 'saved note');
    expired = true; await h.click('reload'); await h.submit('c1');
    assert.doesNotMatch(h.html(), /DO_NOT_RENDER|OLD_REASON|data-screening-form="human"/);
    assert.match(h.html(), /资料已过期，已关闭确认/);
    assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
    await h.click('evidence', 'c1'); assert.doesNotMatch(h.html(), /OLD_REASON|DO_NOT_RENDER/);
  } finally {h.ui.leave();}
});

test('viewer, demo and stale-project preparation cannot create a human confirmation or write', async () => {
  for (const scenario of ['viewer', 'demo', 'leave']) {
    const pending = deferred(); let gets = 0;
    const h = harness(() => {
      gets++;
      return scenario === 'leave' && gets > 1 ? pending.promise : run({mode: scenario === 'demo' ? 'demo' : 'live', candidate: ready()});
    }, {id: 'u', role: scenario === 'viewer' ? 'viewer' : 'admin'});
    try {
      await h.open(); const preparing = h.click('prepare_attach', 'c1');
      if (scenario === 'leave') {await settle(); h.ui.leave(); await h.ui.open('another'); pending.resolve(run({candidate: ready()}));}
      await preparing; await h.submit('c1');
      assert.doesNotMatch(h.html(), /data-screening-form="human"/);
      assert.equal(h.calls.filter(([a]) => a === 'screening.attach').length, 0);
    } finally {h.ui.leave();}
  }
});

test('real-service pages carry global ranking and preserve a focused off-page candidate', () => withScreeningDb(async ctx => {
  const seeded = await seedReadyCandidate(ctx.db, ctx.actor, ctx.project);
  const insert = ctx.sqlite.prepare("INSERT INTO screening_candidates (id,run_id,position,input_key,stage,body_json,version,created_at,updated_at) VALUES (?,?,?,?,?,?,1,'2026-11-23','2026-11-23')");
  for (let i = 1; i < 61; i++) insert.run('extra-' + i, seeded.run.id, i, '@extra' + i, i === 60 ? 'human' : 'collect', JSON.stringify(i === 60 ? {...seeded.candidate.body, assessment: {...seeded.candidate.body.assessment, verdict: 'priority'}} : {}));
  ctx.sqlite.prepare('UPDATE screening_runs SET input_count=61 WHERE id=?').run(seeded.run.id);
  const request = value => operate(ctx.db, ctx.actor, 'screening.get', value, {fetcher() {throw Error('No network');}});
  const first = await request({run_id: seeded.run.id, sort: 'recommendation'});
  assert.equal(first.candidates[0].id, 'extra-60'); assert.equal(first.resultCounts.priority, 1); assert.equal(first.candidates.length, 50);
  const second = await request({run_id: seeded.run.id, offset: 50, sort: 'recommendation', sort_version: first.sortVersion, candidate_id: 'extra-60'});
  assert.equal(second.offset, 50); assert.equal(second.candidate.id, 'extra-60');
  assert.ok(!second.candidates.some(c => c.id === 'extra-60'));
  assert.match(renderScreeningResults(second, {focusCandidate: second.candidate}), /正在复核的达人（当前页之外）/);
  ctx.sqlite.prepare('UPDATE screening_candidates SET version=version+1 WHERE id=?').run('extra-60');
  const reset = await request({run_id: seeded.run.id, offset: 50, sort: 'recommendation', sort_version: first.sortVersion, candidate_id: 'extra-60'});
  assert.equal(reset.offset, 0); assert.equal(reset.listUpdated, true); assert.equal(reset.candidate.id, 'extra-60');
}));

test('compact skip through the real service changes only the task, not CRM contactability', () => withScreeningDb(async ctx => {
  const seeded = await seedReadyCandidate(ctx.db, ctx.actor, ctx.project);
  const creator = await operate(ctx.db, ctx.actor, 'creator.save', {name: 'Existing', platform: 'YouTube', handle: 'demo'});
  const before = ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(creator.id);
  const h = harness((action, input) => operate(ctx.db, ctx.actor, action, input, {fetcher() {throw Error('No network');}}), {id: ctx.actor.id, role: 'member'}, ctx.project.id);
  try {
    await h.open(seeded.run.id); await h.click('prepare_reject', seeded.candidate.id);
    h.note(seeded.candidate.id, 'This task needs a different content angle'); await h.submit(seeded.candidate.id);
    const after = ctx.sqlite.prepare('SELECT * FROM crm_creators WHERE id=?').get(creator.id);
    assert.deepEqual(after, before); assert.equal(after.do_not_contact, 0);
    assert.match(h.html(), /data-result-group="skipped"/); assert.doesNotMatch(h.html(), /prepare_attach/);
    assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_links').get().n, 0);
  } finally {h.ui.leave();}
}));

test('compact real-service attachment reuses an existing record and shows its project link', () => withScreeningDb(async ctx => {
  const seeded = await seedReadyCandidate(ctx.db, ctx.actor, ctx.project);
  const creator = await operate(ctx.db, ctx.actor, 'creator.save', {name: 'Existing', platform: 'YouTube', handle: 'demo'});
  const h = harness((action, input) => operate(ctx.db, ctx.actor, action, input, {fetcher() {throw Error('No network');}}), {id: ctx.actor.id, role: 'member'}, ctx.project.id);
  try {
    await h.open(seeded.run.id); await h.click('prepare_attach', seeded.candidate.id);
    h.note(seeded.candidate.id, 'Verify audience in first conversation'); await h.check('ack-' + seeded.candidate.id);
    await h.submit(seeded.candidate.id);
    assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_creators').get().n, 1);
    assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_links').get().n, 1);
    assert.match(h.html(), new RegExp('#creator/' + creator.id));
    assert.match(h.html(), /查看项目跟进/); assert.doesNotMatch(h.html(), /prepare_attach/);
    assert.equal(h.refreshed, 1);
  } finally {h.ui.leave();}
}));
