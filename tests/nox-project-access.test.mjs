import test from 'node:test';
import assert from 'node:assert/strict';
import { withScreeningDb } from './helpers/d1.mjs';
import { operate } from '../lib/crm.mjs';
import { handleNoxRequest } from '../lib/nox-http.mjs';

function request(operation, projectId) {
  return new Request('https://desk.test/api/nox/' + operation, {
    method: 'POST', headers: { origin: 'https://desk.test', 'content-type': 'application/json' },
    body: JSON.stringify({ projectId, platform: 'YouTube', keywords: 'makeup', brief: 'Find US makeup creators', id: 'synthetic', sourceCreatorId: 'synthetic', targetPlatform: 'YouTube' }),
  });
}

for (const operation of ['plan', 'search', 'lookalikes', 'profile', 'audience']) {
  test(`${operation} checks project existence and ownership before any provider call or audit`, () => withScreeningDb(async ctx => {
    const foreign = await operate(ctx.db, ctx.admin, 'project.save', { name: 'Admin project' });
    let providerCalls = 0;
    const options = { db: ctx.db, actor: ctx.actor, apiKey: 'test-nox', deepseekApiKey: 'test-model', deepseekModel: 'test-model', fetcher: async () => { providerCalls++; throw Error('Provider must not be called'); } };
    const before = ctx.sqlite.prepare('SELECT count(*) n FROM crm_audit').get().n;
    for (const [projectId, expected] of [[foreign.id, 403], ['missing-project', 404], [undefined, 400], ['', 400], [' '.repeat(3), 400], ['a'.repeat(81), 400], [42, 400]]) {
      const response = await handleNoxRequest(request(operation, projectId), operation, options);
      assert.equal(response.status, expected, `${operation}: ${JSON.stringify(projectId)}`);
    }
    assert.equal(providerCalls, 0);
    assert.equal(ctx.sqlite.prepare('SELECT count(*) n FROM crm_audit').get().n, before);
  }));
}

test('owner and admin can source for a real project; a trimmed ID is audited without truncation', () => withScreeningDb(async ctx => {
  let providerCalls = 0;
  for (const actor of [ctx.actor, ctx.admin]) {
    const response = await handleNoxRequest(request('search', ' ' + ctx.project.id + ' '), 'search', {
      db: ctx.db, actor, apiKey: 'test-nox',
      fetcher: async () => { providerCalls++; return Response.json({ success: true, data: { items: [] }, credits: { used: 0.15 } }); },
    });
    assert.equal(response.status, 200);
  }
  assert.equal(providerCalls, 2);
  assert.equal(ctx.sqlite.prepare("SELECT count(*) n FROM crm_audit WHERE action='nox.search' AND entity_id=?").get(ctx.project.id).n, 2);
}));

test('global status remains available without a project and viewer writes stay forbidden', () => withScreeningDb(async ctx => {
  const options = { db: ctx.db, actor: ctx.viewer, apiKey: '', fetcher: async () => { throw Error('No configured provider'); } };
  const status = await handleNoxRequest(new Request('https://desk.test/api/nox/status'), 'status', options);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).canSearch, false);
  assert.equal((await handleNoxRequest(request('search', ctx.project.id), 'search', options)).status, 403);
}));
