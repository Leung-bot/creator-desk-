import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { AsyncLocalStorage } from 'node:async_hooks';
import vm from 'node:vm';

function harness({ dev = true, onFetch = binding => binding } = {}) {
  const bindings = new AsyncLocalStorage();
  let time = 1000;
  const source = stripTypeScriptTypes(readFileSync(new URL('../worker/index.ts', import.meta.url), 'utf8'))
    .replace(/^import .*;\n/gm, '')
    .replaceAll('import.meta.env.DEV', String(dev))
    .replace('export default worker;', 'globalThis.worker = worker;');
  const context = vm.createContext({
    Date: { now: () => time },
    handler: { fetch: (request, env, ctx) => onFetch(bindings.getStore(), request, env, ctx, () => bindings.getStore()) },
    runWithConnectorBinding: (binding, run) => bindings.run(binding, run),
  });
  vm.runInContext(source, context);
  return {
    fetch: (env = {}, ctx = {}) => context.worker.fetch(new Request('https://desk.example/'), env, ctx),
    setTime(value) { time = value; },
  };
}

test('preview binding forwards context and invocation only before its exact expiry', async () => {
  const calls = [];
  const context = { status: 'success', connectors: [] };
  const result = { status: 'success', result: { content: [] } };
  const h = harness();
  const binding = h.fetch({ CONNECTORS: {
    getContext: async () => context,
    invoke: async (...args) => { calls.push(args); return result; },
  } });
  h.setTime(60999);
  assert.equal(await binding.getContext(), context);
  assert.equal(await binding.invoke('creator', 'read', { id: 'one' }), result);
  assert.deepEqual(calls, [['creator', 'read', { id: 'one' }]]);
  h.setTime(61000);
  assert.equal((await binding.getContext()).status, 'request_context_expired');
  assert.equal(Object.hasOwn(await binding.getContext(), 'message'), false);
  const expired = await binding.invoke('creator', 'read', {});
  assert.equal(expired.status, 'request_context_expired');
  assert.ok(expired.message);
  assert.equal(calls.length, 1);
});

test('missing preview invoke returns a structured unavailable result', async () => {
  for (const invoke of [undefined, null, 'not-a-function']) {
    const binding = harness().fetch({ CONNECTORS: { invoke } });
    const result = await binding.invoke('creator', 'read', {});
    assert.equal(result.status, 'binding_unavailable');
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.length);
    assert.equal((await binding.getContext()).status, 'binding_unavailable');
  }
});

test('trusted request binding takes precedence and production never uses preview fallback', () => {
  const trusted = { invoke() {} }, preview = { invoke() { assert.fail('preview called'); } };
  assert.equal(harness().fetch({ CONNECTORS: preview }, { props: { CONNECTORS: trusted } }), trusted);
  assert.equal(harness({ dev: false }).fetch({ CONNECTORS: preview }), undefined);
  assert.equal(harness({ dev: false }).fetch({ CONNECTORS: preview }, { props: { CONNECTORS: trusted } }), trusted);
});

test('overlapping requests retain their own binding across asynchronous handler work', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = { name: 'first' }, second = { name: 'second' };
  const h = harness({ onFetch: async (_binding, _request, _env, _ctx, getBinding) => { await gate; return getBinding(); } });
  const a = h.fetch({}, { props: { CONNECTORS: first } });
  const b = h.fetch({}, { props: { CONNECTORS: second } });
  release();
  assert.equal(await a, first);
  assert.equal(await b, second);
});
