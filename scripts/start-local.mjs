import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LOCAL_MIGRATIONS = Object.freeze([
  { file: 'drizzle/0000_free_leo.sql', table: 'crm_members' },
  { file: 'drizzle/0001_rainy_wildside.sql', table: 'crm_mailboxes' },
  { file: 'drizzle/0002_youtube_screening.sql', table: 'screening_runs' },
  { file: 'drizzle/0003_colorful_pixie.sql', table: 'crm_links', column: 'archived_at' },
  { file: 'drizzle/0004_identity_and_indexes.sql', table: 'crm_creator_identities' },
  { file: 'drizzle/0005_evaluator_cache.sql', table: 'evaluator_cache' },
  { file: 'drizzle/0006_slimy_glorian.sql', table: 'crm_provider_connections' },
]);

export function missingLocalMigrations(tables, linkColumns) {
  const tableSet = new Set(tables || []);
  const columnSet = new Set(linkColumns || []);
  return LOCAL_MIGRATIONS.filter(entry => {
    if (!tableSet.has(entry.table)) return true;
    if (entry.column && !columnSet.has(entry.column)) return true;
    return false;
  }).map(entry => entry.file);
}

function parseDotEnvValue(content, key) {
  const pattern = new RegExp(`^\\s*${key}\\s*=(.*)$`, 'm');
  const match = pattern.exec(content);
  return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

function upsertDotEnvKey(content, key, value) {
  const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
  if (pattern.test(content)) return content.replace(pattern, `${key}=${value}`);
  const prefix = content.length && !content.endsWith('\n') ? '\n' : '';
  return `${content}${prefix}${key}=${value}\n`;
}

export function ensureLocalDevVarsContent(
  existing = '',
  generateSecret = () => crypto.randomBytes(32).toString('base64url'),
) {
  let next = String(existing ?? '');
  const added = [];
  if (!parseDotEnvValue(next, 'PROVIDER_CREDENTIALS_KEY')) {
    next = upsertDotEnvKey(next, 'PROVIDER_CREDENTIALS_KEY', generateSecret());
    added.push('PROVIDER_CREDENTIALS_KEY');
  }
  if (!parseDotEnvValue(next, 'INITIAL_ADMIN_EMAIL')) {
    next = upsertDotEnvKey(next, 'INITIAL_ADMIN_EMAIL', 'seedy@sites.test');
    added.push('INITIAL_ADMIN_EMAIL');
  }
  return { content: next, changed: added.length > 0, added };
}

function runNode(root, args, { capture = false } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = capture ? (result.stderr || result.stdout || '').trim() : '';
    throw new Error(`命令执行失败 (${args.join(' ')})${detail ? `: ${detail}` : ''}`);
  }
  return capture ? result.stdout : '';
}

function parseWranglerJson(stdout) {
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) return [];
  const parsed = JSON.parse(stdout.slice(start, end + 1));
  return Array.isArray(parsed?.[0]?.results) ? parsed[0].results : [];
}

function d1Args(extra) {
  return [
    '--import', './scripts/sites-env.mjs',
    './node_modules/wrangler/bin/wrangler.js',
    'd1', 'execute', 'DB', '--local',
    '--config', 'dist/server/wrangler.json',
    '--persist-to', '.wrangler/state',
    ...extra,
  ];
}

function ensureLocalDatabase(root) {
  const wranglerConfig = path.join(root, 'dist/server/wrangler.json');
  if (!fs.existsSync(wranglerConfig)) {
    console.log('首次初始化：正在生成本地 D1 配置（npm run build）…');
    runNode(root, ['scripts/run-framework.mjs', 'build']);
  }

  const tablesOut = runNode(root, d1Args(['--json', '--command', "SELECT name FROM sqlite_master WHERE type='table'"]), { capture: true });
  const tables = parseWranglerJson(tablesOut).map(row => row.name).filter(Boolean);

  let linkColumns = [];
  if (tables.includes('crm_links')) {
    const colsOut = runNode(root, d1Args(['--json', '--command', 'PRAGMA table_info(crm_links)']), { capture: true });
    linkColumns = parseWranglerJson(colsOut).map(row => row.name).filter(Boolean);
  }

  const pending = missingLocalMigrations(tables, linkColumns);
  for (const file of pending) {
    console.log(`正在应用本地迁移：${file}`);
    runNode(root, d1Args(['--file', file]));
  }
  if (!pending.length) {
    console.log('本地数据库结构已是最新（0000–0006）。');
  }

  runNode(root, d1Args(['--file', 'scripts/seed-local-preview.sql']));
}

function ensureLocalDevVars(root) {
  const devVarsPath = path.join(root, '.dev.vars');
  const existing = fs.existsSync(devVarsPath) ? fs.readFileSync(devVarsPath, 'utf8') : '';
  const { content, changed, added } = ensureLocalDevVarsContent(existing);
  if (changed) {
    fs.writeFileSync(devVarsPath, content, { encoding: 'utf8', mode: 0o600 });
    console.log(`已自动补充本地 .dev.vars 配置：${added.join(', ')}（不会提交到 Git）。`);
  }
}

function main() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const args = process.argv.slice(2);
  const setupOnly = args.includes('--setup-only');
  const portIndex = args.indexOf('--port');
  const port = portIndex !== -1 && args[portIndex + 1] ? args[portIndex + 1] : '5173';
  const host = '127.0.0.1';

  ensureLocalDatabase(root);
  ensureLocalDevVars(root);

  if (setupOnly) {
    console.log('本地环境准备完成。');
    return;
  }

  console.log('');
  console.log('CreatorDesk 本地工作台启动中（本机访问自动免登录）：');
  console.log(`  工作台首页：http://${host}:${port}`);
  console.log(`  我的 API：  http://${host}:${port}/workspace.html#integrations`);
  console.log('  按 Control+C 停止服务。');
  console.log('');

  const child = spawn(
    process.execPath,
    ['scripts/run-framework.mjs', 'dev', '--hostname', host, '--port', port],
    { cwd: root, stdio: 'inherit' },
  );
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('exit', code => process.exit(code ?? 0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
