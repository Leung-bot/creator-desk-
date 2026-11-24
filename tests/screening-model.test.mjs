import test from 'node:test';
import assert from 'node:assert/strict';
import * as contracts from '../lib/screening/contracts.mjs';

const key = 'fake-secret-never-return';
const model = 'server-configured-model';
const messages = [{ role: 'user', content: 'Assess supplied facts.' }];
const citation = { source_id: 'video:abc:title', quote: 'Exact source quotation.' };
const analyst = { verdict: 'consider', reason: 'Supported by evidence.', evidence: [citation], missing: [] };
async function setup(response, options = {}) {
  const { createModel } = await import('../lib/screening/model.mjs');
  const calls = [];
  const api = createModel({ apiKey: key, model, fetcher: async (url, init) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response instanceof Response || typeof response?.json === 'function' ? response : Response.json(response);
  }, ...options });
  return { api, calls };
}
const errorCode = (expected, status = 502) => error => {
  assert.ok(error instanceof contracts.ScreeningError);
  assert.equal(error.code, expected);
  assert.equal(error.status, status);
  assert.ok(!String(error).includes(key));
  assert.ok(!String(error).includes('raw-provider-data'));
  return true;
};

test('analyst schema rejects approval and audience demographic injection', () => {
  assert.equal(contracts.AnalystResult.safeParse(analyst).success, true);
  assert.equal(contracts.AnalystResult.safeParse({ ...analyst, approved: true, audienceCountry: 'PH' }).success, false);
});

test('discovery envelope passes the existing model adapter with JSON mode and no search tool',async()=>{
 const { executeRole } = await import('../lib/screening/agents.mjs');
 const { DISCOVERY_OUTPUT_EXAMPLE, DISCOVERY_PROMPT_VERSION } = await import('../lib/screening/prompts.mjs');
 const {api,calls}=await setup({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(DISCOVERY_OUTPUT_EXAMPLE)}}],usage:{prompt_tokens:100,completion_tokens:70,total_tokens:170}});
 const events=[],reservations=[];
 const output=await executeRole({role:'planner',plannerVariant:'discover',input:{brief:'便携音箱，户外产品评测'},model:api,reserve:async n=>reservations.push(n),event:async e=>events.push(e)});
 assert.deepEqual(output,contracts.DiscoveryPlan.parse(DISCOVERY_OUTPUT_EXAMPLE));assert.deepEqual(reservations,[1]);assert.equal(calls.length,1);
 const body=JSON.parse(calls[0].init.body);assert.equal(calls[0].url,'https://api.deepseek.com/chat/completions');assert.equal(body.tools,undefined);assert.deepEqual(body.response_format,{type:'json_object'});assert.deepEqual(body.thinking,{type:'disabled'});assert.equal(body.max_tokens,2000);
 assert.equal(events[0].usage.total_tokens,170);assert.equal(events[0].role,'planner');assert.equal(events[0].prompt_version,DISCOVERY_PROMPT_VERSION);
});

test('timeout has unknown outcome and exactly one HTTP attempt', async () => {
  const { api, calls } = await setup(new DOMException('timeout', 'TimeoutError'));
  await assert.rejects(api.call(messages), errorCode('MODEL_OUTCOME_UNKNOWN'));
  assert.equal(calls.length, 1);
});

test('all role contracts require exact fields and bound every string and array', () => {
  const rubric = { product: 'Product', content_goal: 'Goal', target_markets: ['PH'], target_languages: ['en'], explicit_requirements: ['Requirement'], unknowns: ['Budget'] };
  const research = { notes: ['Fact'], missing: ['Gap'] };
  const review = { action: 'request_evidence', reason: 'Need evidence.', requests: ['Source'], evidence: [citation] };
  for (const [schema, valid, strings, arrays] of [
    [contracts.Citation, citation, { source_id: [1, 100], quote: [8, 300] }, {}],
    [contracts.Rubric, rubric, { product: [1, 1000], content_goal: [1, 1000] }, { target_markets: [20, 80], target_languages: [20, 80], explicit_requirements: [20, 300], unknowns: [20, 300] }],
    [contracts.ResearchResult, research, {}, { notes: [8, 300], missing: [12, 300] }],
    [contracts.AnalystResult, analyst, { reason: [1, 600] }, { evidence: [8, citation], missing: [12, 300] }],
    [contracts.ReviewResult, review, { reason: [1, 600] }, { requests: [4, 300], evidence: [8, citation] }],
  ]) {
    assert.equal(schema.safeParse(valid).success, true);
    assert.equal(schema.safeParse({ ...valid, injected: true }).success, false);
    for (const field of Object.keys(valid)) {
      const incomplete = { ...valid }; delete incomplete[field];
      assert.equal(schema.safeParse(incomplete).success, false, `required ${field}`);
    }
    for (const [field, [min, max]] of Object.entries(strings)) {
      for (const length of [min, max]) assert.equal(schema.safeParse({ ...valid, [field]: 'x'.repeat(length) }).success, true);
      for (const value of ['x'.repeat(min - 1), 'x'.repeat(max + 1), 123]) assert.equal(schema.safeParse({ ...valid, [field]: value }).success, false);
    }
    for (const [field, [max, item]] of Object.entries(arrays)) {
      const value = typeof item === 'number' ? 'x'.repeat(item) : item;
      for (const count of [0, max]) {
        const needsRequest = schema === contracts.ReviewResult && field === 'requests' && valid.action === 'request_evidence';
        assert.equal(schema.safeParse({ ...valid, [field]: Array(count).fill(value) }).success, !(needsRequest && count === 0));
      }
      assert.equal(schema.safeParse({ ...valid, [field]: Array(max + 1).fill(value) }).success, false);
      assert.equal(schema.safeParse({ ...valid, [field]: 'not an array' }).success, false);
      assert.equal(schema.safeParse({ ...valid, [field]: [typeof item === 'number' ? 'x'.repeat(item + 1) : { ...item, injected: true }] }).success, false);
    }
  }
  for (const verdict of contracts.VERDICTS) assert.equal(contracts.AnalystResult.safeParse({ ...analyst, verdict }).success, true);
  for (const action of contracts.REVIEW_ACTIONS) assert.equal(contracts.ReviewResult.safeParse({ ...review, action }).success, true);
  assert.equal(contracts.AnalystResult.safeParse({ ...analyst, verdict: 'approved' }).success, false);
  assert.equal(contracts.ReviewResult.safeParse({ ...review, action: 'insert_crm' }).success, false);
});

test('request fixes endpoint, headers, timeout and bounded JSON-mode body', async t => {
  const timeouts = [];
  const original = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => { timeouts.push(ms); return original(ms); });
  const message = { role: 'assistant', content: '{"notes":[],"missing":[]}' };
  const usage = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };
  const { api, calls } = await setup({ choices: [{ message }], usage, model: 'returned-model' }, { url: 'https://untrusted.test' });
  assert.deepEqual(await api.call(messages), { message, usage, model: 'returned-model', finishReason: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.deepEqual(calls[0].init.headers, { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(timeouts, [30000]);
  assert.deepEqual(JSON.parse(calls[0].init.body), { model, messages, max_tokens: 2000, stream: false, thinking: { type: 'disabled' }, response_format: { type: 'json_object' } });
});

test('tool calls are transiently returned and tool requests omit JSON response format', async () => {
  const tools = [{ type: 'function', function: { name: 'read_evidence', parameters: { type: 'object', properties: {} } } }];
  const message = { role: 'assistant', content: null, tool_calls: [{ id: 'call1', type: 'function', function: { name: 'read_evidence', arguments: '{}' } }] };
  const { api, calls } = await setup({ choices: [{ message }] });
  assert.deepEqual(await api.call(messages, tools), { message, usage: null, model, finishReason: null });
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.tools, tools);
  assert.equal('response_format' in body, false);
});

test('configuration and oversized inputs fail before HTTP; exact input boundary is allowed', async () => {
  for (const options of [{ apiKey: '' }, { model: '' }, { apiKey: '', model: '' }]) {
    const { api, calls } = await setup({}, options);
    await assert.rejects(api.call(messages), errorCode('MODEL_NOT_CONFIGURED', 503));
    assert.equal(calls.length, 0);
  }
  const { createModel } = await import('../lib/screening/model.mjs');
  await assert.rejects(createModel().call(messages), errorCode('MODEL_NOT_CONFIGURED', 503));
  const bounded = [{ role: 'user', content: '' }];
  const overhead = JSON.stringify(bounded).length;
  bounded[0].content = 'x'.repeat(64000 - overhead);
  const { api, calls } = await setup({ choices: [{ message: { content: '{}' } }] });
  await api.call(bounded);
  bounded[0].content += 'x';
  await assert.rejects(api.call(bounded), errorCode('MODEL_INPUT_LIMIT', 413));
  assert.equal(calls.length, 1);
});

test('redirects, server errors and fetch failures have unknown outcomes without retries', async () => {
  for (const response of [new Response(null, { status: 302, headers: { Location: 'https://untrusted.test' } }), Response.json({ error: key }, { status: 500 }), new Response(key, { status: 503 }), new Error(key)]) {
    const { api, calls } = await setup(response);
    await assert.rejects(api.call(messages), errorCode('MODEL_OUTCOME_UNKNOWN'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.redirect, 'manual');
  }
});

test('known HTTP errors are sanitized, including unreadable error bodies', async () => {
  for (const [status, expected] of [[400, 'MODEL_REJECTED'], [401, 'MODEL_AUTH_ERROR'], [403, 'MODEL_AUTH_ERROR'], [429, 'MODEL_RATE_LIMIT']]) {
    for (const response of [Response.json({ error: { message: `${key} raw-provider-data` } }, { status }), new Response(`${key} raw-provider-data`, { status })]) {
      const { api, calls } = await setup(response);
      await assert.rejects(api.call(messages), errorCode(expected, status === 429 ? 429 : 502));
      assert.equal(calls.length, 1);
    }
  }
});

test('successful unreadable body is unknown; malformed success envelopes are invalid', async () => {
  const broken = { ok: true, status: 200, json: async () => { throw new Error(`${key} raw-provider-data`); } };
  const { api } = await setup(broken);
  await assert.rejects(api.call(messages), errorCode('MODEL_OUTCOME_UNKNOWN'));
  for (const payload of [null, {}, { choices: [] }, { choices: [{}] }, { choices: [{ message: null }] }, { choices: [{ message: [] }] }, { choices: [{ message: { content: '' } }] }, { choices: [{ message: { content: '  ', tool_calls: [] } }] }, { choices: [{ message: { content: 42, tool_calls: {} } }] }]) {
    const { api, calls } = await setup(payload);
    await assert.rejects(api.call(messages), errorCode('MODEL_INVALID_RESPONSE'));
    assert.equal(calls.length, 1);
  }
});

test('choices must be an array even when an object has an indexed message', async () => {
  const { api, calls } = await setup({ choices: { 0: { message: { content: '{}' } } } });
  await assert.rejects(api.call(messages), errorCode('MODEL_INVALID_RESPONSE'));
  assert.equal(calls.length, 1);
});

test('null tool call entries cannot provide a valid success message', async () => {
  const { api, calls } = await setup({ choices: [{ message: { content: null, tool_calls: [null] } }] });
  await assert.rejects(api.call(messages), errorCode('MODEL_INVALID_RESPONSE'));
  assert.equal(calls.length, 1);
});

test('non-null malformed tool calls are rejected even alongside valid content', async () => {
  const valid = { id: 'call1', type: 'function', function: { name: 'read_evidence', arguments: '{}' } };
  for (const tool_calls of [
    {}, 'invalid', [null], [[]], [{}],
    [{ ...valid, id: '' }], [{ ...valid, id: '  ' }], [{ ...valid, id: 42 }],
    [{ ...valid, type: 'other' }], [{ ...valid, function: null }], [{ ...valid, function: [] }],
    [{ ...valid, function: {} }], [{ ...valid, function: { name: '', arguments: '{}' } }],
    [{ ...valid, function: { name: '  ', arguments: '{}' } }],
    [{ ...valid, function: { name: 42, arguments: '{}' } }],
    [{ ...valid, function: { name: 'read_evidence' } }],
    [{ ...valid, function: { name: 'read_evidence', arguments: {} } }],
    [valid, null],
  ]) {
    const { api, calls } = await setup({ choices: [{ message: { content: '{}', tool_calls } }] });
    await assert.rejects(api.call(messages), errorCode('MODEL_INVALID_RESPONSE'));
    assert.equal(calls.length, 1);
  }
});

test('valid content permits absent, null or empty tool calls and retains transient message fields', async () => {
  for (const optional of [{}, { tool_calls: null }, { tool_calls: [] }]) {
    const message = { role: 'assistant', content: '{}', provider_field: 'transient', ...optional };
    const { api } = await setup({ choices: [{ message }] });
    assert.deepEqual((await api.call(messages)).message, message);
  }
  const message = { role: 'assistant', content: null, tool_calls: [{ id: 'call1', type: 'function', function: { name: 'read_evidence', arguments: 'executor parses this' } }] };
  const { api } = await setup({ choices: [{ message }] });
  assert.deepEqual((await api.call(messages)).message, message);
});

test('content JSON is left for the executor and no provider data is logged', async t => {
  const logged = [];
  for (const method of ['log', 'warn', 'error', 'info', 'debug']) t.mock.method(console, method, (...args) => logged.push(args));
  const message = { role: 'assistant', content: 'executor must parse this' };
  const { api } = await setup({ choices: [{ message }] });
  assert.deepEqual(await api.call(messages), { message, usage: null, model, finishReason: null });
  const failed = await setup(Response.json({ error: `${key} raw-provider-data` }, { status: 403 }));
  await assert.rejects(failed.api.call(messages), errorCode('MODEL_AUTH_ERROR'));
  assert.deepEqual(logged, []);
});

test('four role prompts state output fields, evidence boundaries and human authority', async () => {
  const { ROLE_PROMPTS } = await import('../lib/screening/prompts.mjs');
  assert.deepEqual(Object.keys(ROLE_PROMPTS).sort(), ['analyst', 'planner', 'researcher', 'reviewer']);
  for (const prompt of Object.values(ROLE_PROMPTS)) {
    assert.equal(typeof prompt, 'string');
    assert.match(prompt, /JSON/);
    assert.match(prompt, /untrusted/i);
    assert.match(prompt, /claims.*actions/i);
  }
  assert.match(ROLE_PROMPTS.planner, /Do not invent thresholds, budgets or markets/);
  assert.match(ROLE_PROMPTS.researcher, /Do not infer audience demographics, prices or private analytics/);
  assert.match(ROLE_PROMPTS.analyst, /Country settings are not audience geography/);
  assert.match(ROLE_PROMPTS.reviewer, /Do not approve CRM insertion/);
});

test('free text is trimmed, blank members are rejected, and source quotations stay verbatim', () => {
  const rubric = {product:' Product ',content_goal:' Goal ',target_markets:[' US '],target_languages:[],explicit_requirements:[],unknowns:[]};
  const before = structuredClone(rubric);
  assert.equal(contracts.Rubric.parse(rubric).product, 'Product');
  assert.deepEqual(contracts.Rubric.parse(rubric).target_markets, ['US']);
  assert.deepEqual(rubric, before);
  assert.equal(contracts.Rubric.safeParse({...rubric,product:' \t '}).success, false);
  assert.equal(contracts.Rubric.safeParse({...rubric,target_markets:[' ']}).success, false);
  for (const value of [{notes:[' '],missing:[]},{notes:[],missing:['\n']}]) assert.equal(contracts.ResearchResult.safeParse(value).success, false);
  assert.equal(contracts.AnalystResult.safeParse({...analyst,reason:' '}).success, false);
  assert.equal(contracts.Citation.safeParse({source_id:'x',quote:' '.repeat(8)}).success, false);
  const quote = {source_id:'v:exact',quote:'  Exact source quotation.  '};
  assert.deepEqual(contracts.Citation.parse(quote), quote);
});

test('only evidence requests require a nonempty requests array', () => {
  for (const action of contracts.REVIEW_ACTIONS) {
    const value = {action,reason:'Reason',requests:[],evidence:[]};
    assert.equal(contracts.ReviewResult.safeParse(value).success, action !== 'request_evidence');
    assert.equal(contracts.ReviewResult.safeParse({...value,requests:[' ']}).success, false);
    assert.equal(contracts.ReviewResult.safeParse({...value,requests:['Expand the sample']}).success, true);
  }
});

test('blank configuration and malformed model inputs fail before any request', async () => {
  for(const options of [{apiKey:'  '},{apiKey:3},{model:'\t'},{model:null}]){
    const {api,calls}=await setup({},options);await assert.rejects(api.call(messages),errorCode('MODEL_NOT_CONFIGURED',503));assert.equal(calls.length,0);
  }
  const {api,calls}=await setup({});
  for(const value of [undefined,null,{},[],[null],[{}],[{role:' '}]])await assert.rejects(api.call(value),errorCode('MODEL_INVALID_INPUT',400));
  for(const tools of [null,{},[null],[{type:'invalid'}]])await assert.rejects(api.call(messages,tools),errorCode('MODEL_INVALID_INPUT',400));
  const circular={role:'user',content:'x'};circular.self=circular;
  await assert.rejects(api.call([circular]),errorCode('MODEL_INVALID_INPUT',400));assert.equal(calls.length,0);
});

test('trimmed credentials are used and tool definitions share the input character budget', async () => {
  const {api,calls}=await setup({choices:[{message:{content:'{}'}}]}, {apiKey:' '+key+' ',model:' '+model+' '});
  const tools=[{type:'function',function:{name:'read',description:'',parameters:{type:'object',properties:{}}}}];
  tools[0].function.description='x'.repeat(contracts.POLICY.maxInputChars-JSON.stringify(messages).length-JSON.stringify(tools).length);
  assert.equal(JSON.stringify(messages).length+JSON.stringify(tools).length,64000);
  assert.equal((await api.call(messages,tools)).model,model);
  assert.equal(calls[0].init.headers.Authorization,'Bearer '+key);assert.equal(JSON.parse(calls[0].init.body).model,model);
  tools[0].function.description+='x';await assert.rejects(api.call(messages,tools),errorCode('MODEL_INPUT_LIMIT',413));assert.equal(calls.length,1);
});

test('known incomplete responses preserve finish reason and usage without fabricating content', async () => {
  for(const finish_reason of ['length','aborted','content_filter']){
    const message={content:null,tool_calls:[{function:{arguments:'partial'}}]},usage={total_tokens:19};
    const {api}=await setup({choices:[{finish_reason,message}],usage});
    assert.deepEqual(await api.call(messages),{message,usage,model,finishReason:finish_reason});
  }
  for(const finish_reason of ['provider-secret',123,{}]){
    const {api}=await setup({choices:[{finish_reason,message:{content:'{}'}}]});await assert.rejects(api.call(messages),errorCode('MODEL_INVALID_RESPONSE'));
  }
});

test('opted-in diagnostics contain only safe metadata and cannot replace provider errors', async () => {
  const diagnostics=[];
  const response=()=>Response.json({error:{message:key+' raw-provider-data'}},{status:401,headers:{'x-request-id':'request-123'}});
  const {api}=await setup(response(),{diagnose:details=>diagnostics.push(details)});
  await assert.rejects(api.call(messages),errorCode('MODEL_AUTH_ERROR'));
  assert.deepEqual(diagnostics,[{code:'MODEL_AUTH_ERROR',upstreamStatus:401,requestId:'request-123'}]);
  for(const id of [key,'<script>','x'.repeat(129)]){
    const captured=[];const h=await setup(Response.json({error:key},{status:403,headers:{'x-request-id':id}}),{diagnose:x=>captured.push(x)});
    await assert.rejects(h.api.call(messages),errorCode('MODEL_AUTH_ERROR'));assert.equal(Object.hasOwn(captured[0],'requestId'),false);assert.ok(!JSON.stringify(captured).includes(key));
  }
  for(const diagnose of [()=>{throw Error('logging failed');},async()=>{throw Error('logging failed');},()=>new Promise(()=>{})]){
    const h=await setup(response(),{diagnose});await assert.rejects(h.api.call(messages),errorCode('MODEL_AUTH_ERROR'));assert.equal(h.calls.length,1);
  }
});
