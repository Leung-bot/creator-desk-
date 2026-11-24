import test from 'node:test';
import assert from 'node:assert/strict';
import {formatTaskTime, connectionPresentation} from '../public/screening-presentation.mjs';

const configured = {youtubeConfigured:true, modelConfigured:true, modelName:'deepseek-flash'};

test('task timestamps follow the viewer time zone including day rollover', () => {
  const value='2026-11-24T03:24:14.931Z';
  assert.equal(formatTaskTime(value,{timeZone:'Asia/Shanghai'}),'11-24 11:24');
  assert.equal(formatTaskTime(value,{timeZone:'America/Los_Angeles'}),'11-23 19:24');
  assert.equal(formatTaskTime('2026-11-24T16:01:00Z',{timeZone:'Asia/Shanghai'}),'11-25 00:01');
  for(const value of [undefined,null,'','invalid'])assert.equal(formatTaskTime(value),'时间未记录');
});

test('configured services stay folded without claiming a connectivity check', () => {
  assert.deepEqual(connectionPresentation(configured),{open:false,tone:'success',label:'服务已配置',code:''});
  assert.equal(connectionPresentation(null).open,false);
  for(const missing of [{youtubeConfigured:false},{modelConfigured:false}]) {
    const state=connectionPresentation({...configured,...missing});
    assert.equal(state.open,true);assert.equal(state.tone,'warn');
  }
  assert.equal(connectionPresentation(null,null,'Status request failed').open,true);
});

test('only current provider failures expand the service disclosure', () => {
  for(const run of [
    {settings:{plan_error:'MODEL_AUTH_ERROR'}},
    {discovery:{errorCode:'YOUTUBE_QUOTA'}},
    {candidates:[{stage:'unknown_outcome',body:{errorCode:'MODEL_OUTCOME_UNKNOWN'}}]}
  ])assert.equal(connectionPresentation(configured,run).open,true);
  const recovered={status:'complete',candidates:[{stage:'human',body:{errorCode:'MODEL_RATE_LIMIT'}}],events:[{summary:{code:'MODEL_AUTH_ERROR'}}]};
  assert.equal(connectionPresentation(configured,recovered).open,false);
  assert.equal(connectionPresentation(configured,{settings:{plan_error:'MODEL_SCHEMA'}}).open,false);
});
