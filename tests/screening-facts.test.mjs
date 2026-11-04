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
    assert.equal(evidence.docs.length, 6);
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
  assert.equal(evidence.docs.length, 4);
  assert.equal(evidence.docs[0].text, syntheticChannel.title+'\n');
  assert.equal(evidence.docs[2].text, videos[1].title+'\n');
  assert.equal(evidence.declaredCountry, null);
  assert.equal(evidence.audienceCountry, null);
  assert.deepEqual(makeEvidence(syntheticChannel, []).views, {sampleSize:0,mean:null,median:null,maxShare:null});
});
