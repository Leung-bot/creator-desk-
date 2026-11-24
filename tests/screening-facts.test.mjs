import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeViews, assertCitations, makeEvidence } from '../lib/screening/facts.mjs';
import { syntheticChannel, syntheticVideos } from './fixtures/screening.mjs';

test('summarizes a skewed view sample without hiding the outlier', () => {
  assert.deepEqual(summarizeViews([2000,2200,2500,3000,90000]), {
    sampleSize:5, mean:19940, median:2500, maxShare:90000/99700,
  });
});

test('counts zero but excludes missing, negative, nonnumeric and nonfinite values', () => {
  assert.equal(summarizeViews([0,null]).sampleSize, 1);
  assert.deepEqual(summarizeViews([null]), {sampleSize:0,mean:null,median:null,maxShare:null});
  assert.deepEqual(summarizeViews([0, null, undefined, -1, NaN, Infinity, '10', 10]), {
    sampleSize:2,mean:5,median:5,maxShare:1,
  });
  assert.deepEqual(summarizeViews([0,0]), {sampleSize:2,mean:0,median:0,maxShare:null});
  assert.deepEqual(summarizeViews([]), {sampleSize:0,mean:null,median:null,maxShare:null});
});

test('sorts a copy and computes an even sample median', () => {
  const values = [8,2,4,0];
  assert.equal(summarizeViews(values).median, 3);
  assert.deepEqual(values, [8,2,4,0]);
});

const docs = [{id:'v:abcdefghijk',text:'Mobile game tutorials for beginners.'}];
test('accepts a quote located in its cited source', () => {
  assert.doesNotThrow(() => assertCitations([{source_id:'v:abcdefghijk',quote:'Mobile game tutorials'}], docs));
  assert.doesNotThrow(() => assertCitations([], docs));
});

test('rejects invented quotes, invented IDs, and quotes from a different source', () => {
  for (const citation of [
    {source_id:'v:abcdefghijk',quote:'US audience is 90%'},
    {source_id:'v:invented000',quote:'Mobile game tutorials'},
    {source_id:'c:channel',quote:'Mobile game tutorials'},
  ]) {
    assert.throws(() => assertCitations([citation], [...docs,{id:'c:channel',text:'Outdoor speaker tests.'}]), /引用无法在原始资料中定位/);
  }
});

test('enforces citation count and quote length boundaries', () => {
  const source = [{id:'x',text:'a'.repeat(301)}];
  assert.throws(() => assertCitations(null, source), /引用格式无效/);
  assert.throws(() => assertCitations(Array(9).fill({source_id:'x',quote:'a'.repeat(8)}), source), /引用格式无效/);
  for (const quote of ['a'.repeat(7), 'a'.repeat(301), null, 123]) {
    assert.throws(() => assertCitations([{source_id:'x',quote}], source), /引用无法在原始资料中定位/);
  }
  assert.throws(() => assertCitations([null], source), /引用无法在原始资料中定位/);
  assert.doesNotThrow(() => assertCitations(Array(8).fill({source_id:'x',quote:'a'.repeat(8)}), source));
  assert.doesNotThrow(() => assertCitations([{source_id:'x',quote:'a'.repeat(300)}], source));
});

test('builds source documents and preserves unknown audience despite declared country or subscribers', () => {
  assert.equal(syntheticChannel.synthetic, true);
  assert.ok(syntheticVideos.every(v => v.synthetic));
  for (const subscribers of [null, 1000000]) {
    const evidence = makeEvidence({...syntheticChannel, subscribers}, syntheticVideos);
    assert.equal(evidence.audienceCountry, null);
    assert.equal(evidence.declaredCountry, 'PH');
    assert.equal(evidence.views.median, 2500);
    assert.equal(evidence.docs.length, 7);
    assert.deepEqual(evidence.docs[0], {
      id:'c:'+syntheticChannel.id,
      url:'https://www.youtube.com/channel/'+syntheticChannel.id,
      text:syntheticChannel.title+'\n'+syntheticChannel.description,
    });
    assert.deepEqual(evidence.docs[1], {
      id:'v:'+syntheticVideos[0].id,
      url:'https://www.youtube.com/watch?v='+syntheticVideos[0].id,
      text:syntheticVideos[0].title+'\n'+syntheticVideos[0].description,
    });
  }
});

test('includes supplied videos across mixed durations and partial missing metrics', () => {
  const videos = syntheticVideos.slice(0,3).map((v,i) => ({...v,
    duration:['PT30S','PT8M',null][i], views:[0,null,100][i], description:i === 1 ? null : v.description,
  }));
  const evidence = makeEvidence({...syntheticChannel,description:null,declaredCountry:null}, videos);
  assert.deepEqual(evidence.views, {sampleSize:2,mean:50,median:50,maxShare:1});
  assert.equal(evidence.docs.length, 5);
  assert.equal(evidence.docs[0].text, syntheticChannel.title+'\n');
  assert.equal(evidence.docs[2].text, videos[1].title+'\n');
  assert.equal(evidence.declaredCountry, null);
  assert.equal(evidence.audienceCountry, null);
  assert.deepEqual(makeEvidence(syntheticChannel, []).views, {sampleSize:0,mean:null,median:null,maxShare:null});
});

test('missing titles preserve source identity and usable quotations without invented text', () => {
  for (const title of [undefined, null, '']) {
    const evidence = makeEvidence({id:'channel-x',title}, [
      {id:'video-x',title,description:'Original description',views:0},
    ]);
    assert.deepEqual(evidence.docs.slice(0,2), [
      {id:'c:channel-x',url:'https://www.youtube.com/channel/channel-x',text:'\n'},
      {id:'v:video-x',url:'https://www.youtube.com/watch?v=video-x',text:'\nOriginal description'},
    ]);
    assert.doesNotThrow(() => assertCitations([
      {source_id:'v:video-x',quote:'Original description'},
    ], evidence.docs));
    assert.deepEqual(evidence.views, {sampleSize:1,mean:0,median:0,maxShare:null});
    assert.equal(evidence.audienceCountry, null);
  }
});

test('absent samples remain unknown while invalid sample structures fail explicitly', () => {
  assert.deepEqual(summarizeViews(), {sampleSize:0,mean:null,median:null,maxShare:null});
  assert.deepEqual(makeEvidence(syntheticChannel).views, summarizeViews([]));
  for (const values of [null,{},'100',2]) {
    for (const operation of [() => summarizeViews(values),() => makeEvidence(syntheticChannel,values)]) {
      assert.throws(operation, error => error.code === 'EVIDENCE_INVALID' && error.status === 502);
    }
  }
  for (const videos of [[null],[{}],[{id:''}]]) assert.throws(() => makeEvidence(syntheticChannel,videos), error => error.code === 'EVIDENCE_INVALID');
});

test('citation matching normalizes line endings only and never rewrites original data', () => {
  const docs = [{id:'source',text:'Alpha\r\nBeta\nCase Sensitive with   spaces'}];
  const citations = [{source_id:'source',quote:'Alpha\nBeta'}];
  const original = structuredClone({docs,citations});
  assert.doesNotThrow(() => assertCitations(citations, docs));
  assert.deepEqual({docs,citations}, original);
  for (const quote of ['alpha\nBeta','with spaces',' '.repeat(8)]) {
    assert.throws(() => assertCitations([{source_id:'source',quote}], docs), error => error.code === 'CITATION_INVALID' && error.status === 502);
  }
  assert.throws(() => assertCitations([], null), error => error.code === 'EVIDENCE_INVALID');
});
