import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './paths.js';
import { validateSafeHttpsUrl } from './web.js';

const APPS_FILE = path.join(DATA_DIR, 'apps.json');
const APP_INDEX_FILE = path.join(DATA_DIR, 'app_index.json');
const BOOKMARKS_FILE = path.join(DATA_DIR, 'bookmarks.json');
const ROUTINES_FILE = path.join(DATA_DIR, 'routines.json');
const TRUSTED_DOMAINS_FILE = path.join(DATA_DIR, 'trusted_domains.json');
const CHROME_EXE = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function launchDetached(executable, args = []) {
  const child = spawn(executable, args, {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: false,
  });
  child.unref();
}

export function getTrustedApps() {
  return readJson(APPS_FILE, {});
}

export function getIndexedApps() {
  return readJson(APP_INDEX_FILE, []);
}

export function getBookmarks() {
  return readJson(BOOKMARKS_FILE, {});
}

export function getRoutines() {
  return readJson(ROUTINES_FILE, {});
}

export function getTrustedDomains() {
  return readJson(TRUSTED_DOMAINS_FILE, []);
}

export function isDomainTrusted(hostname) {
  const host = String(hostname || '').toLowerCase();
  const list = getTrustedDomains().map((d) => String(d).toLowerCase());
  return list.some((d) => host === d || host.endsWith(`.${d}`));
}

export function resolveAppLookup(query) {
  const needle = String(query || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  if (!needle) return null;

  const trusted = getTrustedApps();
  if (trusted[needle]) {
    return { key: needle, trusted: true, ...trusted[needle] };
  }

  const indexed = getIndexedApps();
  const exact = indexed.find((a) => a.key === needle || a.name.toLowerCase() === String(query).trim().toLowerCase());
  if (exact) {
    return { key: exact.key, name: exact.name, trusted: false, type: 'uwp', target: exact.appId };
  }
  const partial = indexed.find((a) => a.key.includes(needle) || a.name.toLowerCase().includes(String(query).trim().toLowerCase()));
  if (partial) {
    return { key: partial.key, name: partial.name, trusted: false, type: 'uwp', target: partial.appId };
  }
  return null;
}

export function trustAppEntry(appInfo) {
  const trusted = getTrustedApps();
  trusted[appInfo.key] = { type: appInfo.type, target: appInfo.target, ...(appInfo.args ? { args: appInfo.args } : {}) };
  writeJson(APPS_FILE, trusted);
}

export function launchAppEntry(entry) {
  if (!entry) throw new Error('App entry not found.');
  if (entry.type === 'uri') {
    launchDetached('C:\\Windows\\explorer.exe', [entry.target]);
    return { ok: true, launched: entry.key, type: 'uri' };
  }
  if (entry.type === 'exe') {
    if (!fs.existsSync(entry.target)) {
      throw new Error(`Executable not found: ${entry.target}`);
    }
    launchDetached(entry.target, Array.isArray(entry.args) ? entry.args : []);
    return { ok: true, launched: entry.key, type: 'exe' };
  }
  if (entry.type === 'uwp') {
    launchDetached('C:\\Windows\\explorer.exe', [`shell:AppsFolder\\${entry.target}`]);
    return { ok: true, launched: entry.key, name: entry.name, type: 'uwp' };
  }
  throw new Error(`Unsupported app type: ${entry.type}`);
}

export function launchChromeUrl(rawUrl, profile = 'Default') {
  const parsed = validateSafeHttpsUrl(rawUrl);
  const safeProfile = /^[a-zA-Z0-9 _-]+$/.test(String(profile || '')) ? String(profile) : 'Default';
  if (fs.existsSync(CHROME_EXE)) {
    launchDetached(CHROME_EXE, [`--profile-directory=${safeProfile}`, parsed.toString()]);
    return { ok: true, browser: 'chrome', profile: safeProfile, url: parsed.toString() };
  }
  launchDetached('C:\\Windows\\explorer.exe', [parsed.toString()]);
  return { ok: true, browser: 'default', url: parsed.toString() };
}

export function launchBookmark(key) {
  const bookmarks = getBookmarks();
  const norm = String(key || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const entry = bookmarks[norm];
  if (!entry) {
    const available = Object.keys(bookmarks).join(', ');
    throw new Error(`Unknown bookmark "${key}". Available: ${available}`);
  }
  return { key: norm, ...launchChromeUrl(entry.url, entry.profile || 'Default') };
}

export function executeRoutine(name) {
  const routines = getRoutines();
  const norm = String(name || '').trim().toLowerCase();
  const steps = routines[norm];
  if (!Array.isArray(steps)) {
    throw new Error(`Unknown routine "${name}". Available: ${Object.keys(routines).join(', ')}`);
  }
  const results = [];
  for (const step of steps) {
    if (step.type === 'app') {
      const app = resolveAppLookup(step.target);
      if (app && app.trusted) {
        results.push(launchAppEntry(app));
      } else {
        results.push({ ok: false, skipped: step.target, reason: 'not trusted' });
      }
    } else if (step.type === 'bookmark') {
      results.push(launchBookmark(step.target));
    }
  }
  return { ok: true, routine: norm, results };
}
