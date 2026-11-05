import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const script = fileURLToPath(new URL('../scripts/prepare-screening-release.mjs', import.meta.url));
async function fixture(t) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'screening-release-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}
async function put(cwd, name, value = 'PRIVATE_FIXTURE_VALUE') {
  const target = path.join(cwd, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, value);
}
const run = cwd => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });

test('release removes nested generated env files while keeping worker, assets and source secrets', async t => {
  const cwd = await fixture(t);
  const secrets = ['dist/.env', 'dist/.env.production', 'dist/server/.dev.vars', 'dist/server/nested/.dev.vars.local'];
  for (const name of [...secrets, '.dev.vars', '.env.local', 'source/.env', 'dist/server/index.js', 'dist/client/app.css', 'dist/server/wrangler.json']) await put(cwd, name);
  const result = run(cwd);
  assert.equal(result.status, 0, result.stderr);
  for (const name of secrets) await assert.rejects(readFile(path.join(cwd, name)), { code: 'ENOENT' });
  for (const name of ['.dev.vars', '.env.local', 'source/.env', 'dist/server/index.js', 'dist/client/app.css', 'dist/server/wrangler.json']) assert.equal(await readFile(path.join(cwd, name), 'utf8'), 'PRIVATE_FIXTURE_VALUE');
  assert.ok(!`${result.stdout}${result.stderr}`.includes('PRIVATE_FIXTURE_VALUE'));
  assert.match(result.stdout, /dist\/server\/\.dev.vars/);
  assert.equal(run(cwd).status, 0, 'repeated cleanup must be safe');
});

test('release rejects nested directory symlink before deleting anything', async t => {
  const cwd = await fixture(t);
  await put(cwd, 'outside/.dev.vars');
  await put(cwd, 'dist/.env');
  await symlink(path.join(cwd, 'outside'), path.join(cwd, 'dist', 'linked'));
  const result = run(cwd);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /拒绝符号链接/);
  assert.equal(await readFile(path.join(cwd, 'outside/.dev.vars'), 'utf8'), 'PRIVATE_FIXTURE_VALUE');
  assert.equal(await readFile(path.join(cwd, 'dist/.env'), 'utf8'), 'PRIVATE_FIXTURE_VALUE');
});

test('release rejects env file symlink rather than following it', async t => {
  const cwd = await fixture(t);
  await put(cwd, 'outside/private');
  await mkdir(path.join(cwd, 'dist'));
  await symlink(path.join(cwd, 'outside/private'), path.join(cwd, 'dist/.dev.vars'));
  const result = run(cwd);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /拒绝符号链接/);
  assert.equal(await readFile(path.join(cwd, 'outside/private'), 'utf8'), 'PRIVATE_FIXTURE_VALUE');
});

test('release rejects a symlink dist root', async t => {
  const cwd = await fixture(t);
  await put(cwd, 'outside/.env');
  await symlink(path.join(cwd, 'outside'), path.join(cwd, 'dist'));
  const result = run(cwd);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dist 必须是实际目录/);
  assert.equal(await readFile(path.join(cwd, 'outside/.env'), 'utf8'), 'PRIVATE_FIXTURE_VALUE');
});

test('release fails on missing output and accepts an empty real directory', async t => {
  const cwd = await fixture(t);
  const missing = run(cwd);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /ENOENT/);
  await mkdir(path.join(cwd, 'dist'));
  assert.equal(run(cwd).status, 0);
  assert.deepEqual(await readdir(path.join(cwd, 'dist')), []);
});
