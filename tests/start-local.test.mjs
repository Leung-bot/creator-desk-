import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOCAL_MIGRATIONS,
  ensureLocalDevVarsContent,
  missingLocalMigrations,
} from '../scripts/start-local.mjs';

test('missingLocalMigrations returns all migrations on an empty database', () => {
  assert.deepEqual(
    missingLocalMigrations([], []),
    LOCAL_MIGRATIONS.map(entry => entry.file),
  );
});

test('missingLocalMigrations only selects unapplied migrations on an existing local database', () => {
  const existingTables = [
    'crm_members',
    'crm_mailboxes',
    'crm_links',
    'screening_runs',
    'crm_creator_identities',
    'evaluator_cache',
  ];
  assert.deepEqual(
    missingLocalMigrations(existingTables, ['id', 'archived_at']),
    ['drizzle/0006_slimy_glorian.sql'],
  );
  assert.deepEqual(
    missingLocalMigrations([...existingTables, 'crm_provider_connections'], ['id', 'archived_at']),
    [],
  );
});

test('ensureLocalDevVarsContent appends missing local bootstrap keys without overwriting existing API keys', () => {
  const existing = 'YOUTUBE_API_KEY=keep-me\nNOXINFLUENCER_API_KEY=keep-nox\n';
  const result = ensureLocalDevVarsContent(existing, () => 'generated-32b-secret');
  assert.equal(result.changed, true);
  assert.deepEqual(result.added, ['PROVIDER_CREDENTIALS_KEY', 'INITIAL_ADMIN_EMAIL']);
  assert.match(result.content, /^YOUTUBE_API_KEY=keep-me$/m);
  assert.match(result.content, /^NOXINFLUENCER_API_KEY=keep-nox$/m);
  assert.match(result.content, /^PROVIDER_CREDENTIALS_KEY=generated-32b-secret$/m);
  assert.match(result.content, /^INITIAL_ADMIN_EMAIL=seedy@sites\.test$/m);
});

test('ensureLocalDevVarsContent is idempotent when bootstrap keys already exist', () => {
  const existing = 'PROVIDER_CREDENTIALS_KEY=already-set\nINITIAL_ADMIN_EMAIL=admin@example.com\n';
  const result = ensureLocalDevVarsContent(existing, () => 'should-not-be-used');
  assert.equal(result.changed, false);
  assert.deepEqual(result.added, []);
  assert.equal(result.content, existing);
});
