import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

// Run after the build and before archiving, with no concurrent output writers.
// Preflight the entire tree so a symlink aborts before any deletion happens.
const root = path.resolve('dist');
const pending = [];
async function inspect(target) {
  const stat = await lstat(target);
  const relative = path.relative(process.cwd(), target);
  if (stat.isSymbolicLink()) throw new Error(`拒绝符号链接: ${relative}`);
  if (stat.isDirectory()) {
    for (const name of (await readdir(target)).sort()) await inspect(path.join(target, name));
  } else if (!stat.isFile()) {
    throw new Error(`拒绝特殊文件: ${relative}`);
  } else if (/^(\.env|\.dev\.vars)/.test(path.basename(target))) {
    pending.push(target);
  }
}
try {
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('dist 必须是实际目录');
  await inspect(root);
  for (const target of pending) {
    await unlink(target);
    console.log(path.relative(process.cwd(), target));
  }
} catch (error) {
  // Never read environment values or include source file contents in diagnostics.
  console.error(error.code ? `发布清理失败: ${error.code} (dist)` : `发布清理失败: ${error.message}`);
  process.exitCode = 1;
}
