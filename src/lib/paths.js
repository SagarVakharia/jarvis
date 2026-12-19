import fs from 'node:fs';
import path from 'node:path';

export const WORKSPACE_ROOT = 'D:\\Jarvis\\workspace';
export const SNAPSHOT_DIR = 'D:\\Jarvis\\backups\\snapshots';
export const DATA_DIR = 'D:\\Jarvis\\data';
export const DB_PATH = path.join(DATA_DIR, 'jarvis.db');

const RESERVED_WIN_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

/**
 * Resolves a user/LLM-provided relative path strictly inside D:\Jarvis\workspace.
 * Blocks traversal, drive letters, UNC paths, reserved device names, and symlink escapes.
 */
export function resolveInWorkspace(relativePath = '.') {
  if (typeof relativePath !== 'string') {
    throw new Error('Path must be a string.');
  }
  const cleaned = relativePath.trim();
  if (!cleaned) {
    throw new Error('Path cannot be empty.');
  }
  if (cleaned.includes('\0')) {
    throw new Error('Null byte in path is forbidden.');
  }
  if (/^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith('\\\\') || cleaned.startsWith('/')) {
    throw new Error('Absolute paths are forbidden. Use paths relative to D:\\Jarvis\\workspace.');
  }

  for (const segment of cleaned.split(/[\\/]+/)) {
    if (!segment) continue;
    if (segment === '..') {
      throw new Error('Path traversal (..) is forbidden.');
    }
    const base = segment.split('.')[0].toUpperCase();
    if (RESERVED_WIN_NAMES.has(base)) {
      throw new Error(`Reserved Windows device name "${segment}" is forbidden.`);
    }
  }

  const rootResolved = path.resolve(WORKSPACE_ROOT);
  const candidate = path.resolve(rootResolved, cleaned);
  const rootPrefix = rootResolved.toLowerCase() + path.sep;
  if (candidate.toLowerCase() !== rootResolved.toLowerCase() && !candidate.toLowerCase().startsWith(rootPrefix)) {
    throw new Error('Resolved path escapes workspace jail.');
  }

  // If the target or its parent already exists, verify realpath (blocks symlinks / NTFS junctions).
  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (fs.existsSync(probe)) {
    const realRoot = fs.realpathSync(rootResolved).toLowerCase();
    const realProbe = fs.realpathSync(probe).toLowerCase();
    if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) {
      throw new Error('Symlink or junction escape detected.');
    }
  }

  return candidate;
}

export function toRelativeWorkspacePath(absPath) {
  const rel = path.relative(path.resolve(WORKSPACE_ROOT), path.resolve(absPath));
  return rel ? rel.replaceAll('\\', '/') : '.';
}
