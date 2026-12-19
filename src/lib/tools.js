import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { resolveInWorkspace, toRelativeWorkspacePath } from './paths.js';
import {
  appendAudit,
  recordSnapshot,
  saveEncryptedMemory,
  searchEncryptedMemories,
} from './memory.js';
import {
  executeRoutine,
  getBookmarks,
  getIndexedApps,
  getRoutines,
  getTrustedApps,
  isDomainTrusted,
  launchAppEntry,
  launchBookmark,
  launchChromeUrl,
  resolveAppLookup,
} from './desktop.js';
import { fetchPublicUpdateText, validateSafeHttpsUrl } from './web.js';

const execFileAsync = promisify(execFile);
const PODMAN_EXE = 'C:\\Program Files\\RedHat\\Podman\\podman.exe';

export const TOOL_SPECS = {
  // Tier 0 — Read-only inside jail (auto-approved)
  list_files: {
    tier: 0,
    description: 'List files and folders inside a relative directory of D:\\Jarvis\\workspace.',
    schema: z.object({
      path: z.string().default('.').describe('Relative directory path inside workspace'),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path inside workspace (use "." for root)' },
      },
      required: ['path'],
    },
    async execute({ path: relPath }) {
      const target = resolveInWorkspace(relPath || '.');
      if (!fs.existsSync(target)) {
        return { error: `Directory not found: ${relPath}` };
      }
      const stat = fs.statSync(target);
      if (!stat.isDirectory()) {
        return { error: `Not a directory: ${relPath}` };
      }
      const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, 100).map((e) => ({
        name: e.name,
        type: e.isDirectory() ? 'dir' : 'file',
      }));
      return { path: toRelativeWorkspacePath(target), entries };
    },
  },

  read_file: {
    tier: 0,
    description: 'Read a text file inside D:\\Jarvis\\workspace (max 32 KB).',
    schema: z.object({
      path: z.string().min(1).describe('Relative file path inside workspace'),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
      },
      required: ['path'],
    },
    async execute({ path: relPath }) {
      const target = resolveInWorkspace(relPath);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { error: `File not found: ${relPath}` };
      }
      const buf = fs.readFileSync(target);
      const truncated = buf.length > 32768;
      return {
        path: toRelativeWorkspacePath(target),
        bytes: buf.length,
        truncated,
        content: buf.subarray(0, 32768).toString('utf8'),
      };
    },
  },

  search_memory: {
    tier: 0,
    description: 'Search Jarvis encrypted local memory (AES-256-GCM) for saved notes.',
    schema: z.object({
      query: z.string().default(''),
      limit: z.number().int().min(1).max(20).default(5),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords to search' },
        limit: { type: 'integer', description: 'Maximum results (1-20)' },
      },
      required: ['query'],
    },
    async execute({ query, limit }) {
      const matches = searchEncryptedMemories(query, limit);
      return { count: matches.length, matches };
    },
  },

  // Tier 1 — Write inside jail (logged + automatic undo snapshot)
  write_file: {
    tier: 1,
    description: 'Create or overwrite a text file inside D:\\Jarvis\\workspace. Automatically snapshots previous content for Undo.',
    schema: z.object({
      path: z.string().min(1),
      content: z.string().max(131072),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
        content: { type: 'string', description: 'Text content to write' },
      },
      required: ['path', 'content'],
    },
    async execute({ path: relPath, content }) {
      const target = resolveInWorkspace(relPath);
      const normalizedRel = toRelativeWorkspacePath(target);
      const snap = recordSnapshot(normalizedRel, target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      return {
        ok: true,
        path: normalizedRel,
        bytes: Buffer.byteLength(content, 'utf8'),
        snapshotId: snap.id,
        previousExisted: snap.existed,
      };
    },
  },

  save_memory: {
    tier: 1,
    description: 'Save a note encrypted with AES-256-GCM into Jarvis local memory.',
    schema: z.object({
      title: z.string().min(1).max(200),
      content: z.string().min(1).max(8192),
      tags: z.array(z.string().max(40)).max(10).default([]),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title for the note' },
        content: { type: 'string', description: 'Note content to encrypt and store' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags' },
      },
      required: ['title', 'content'],
    },
    async execute({ title, content, tags }) {
      const saved = saveEncryptedMemory({ title, content, tags });
      return { ok: true, ...saved };
    },
  },

  // v2 — Safe Desktop, Browser Profile & Public Update Tools
  list_apps: {
    tier: 0,
    description: 'Search installed Windows apps, pinned bookmarks, and routines.',
    schema: z.object({
      filter: z.string().default(''),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional keyword to filter app names' },
      },
      required: [],
    },
    async execute({ filter }) {
      const q = String(filter || '').toLowerCase();
      const trusted = Object.keys(getTrustedApps());
      const matches = getIndexedApps()
        .filter((a) => !q || a.name.toLowerCase().includes(q) || a.key.includes(q))
        .slice(0, 25)
        .map((a) => a.name);
      return {
        trustedApps: trusted,
        bookmarks: Object.keys(getBookmarks()),
        routines: Object.keys(getRoutines()),
        matchedInstalledApps: matches,
      };
    },
  },

  open_app: {
    tier: 1,
    resolveTier({ name }) {
      const app = resolveAppLookup(name);
      return app && app.trusted ? 1 : 2;
    },
    description: 'Open an installed Windows app (e.g. camera, vscode, calculator, spotify, whatsapp). Trusted apps launch immediately (T1); new apps require approval (T2).',
    schema: z.object({
      name: z.string().min(1).max(80),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'App name to launch (e.g. camera, calculator, vscode, notepad)' },
      },
      required: ['name'],
    },
    preview({ name }) {
      const app = resolveAppLookup(name);
      if (!app) return `OPEN APP: "${name}" (not found in installed app index)`;
      return `OPEN INSTALLED APP (first-time T2 approval):\n  ${app.name || app.key}\n  Target: ${app.target}`;
    },
    async execute({ name }) {
      const app = resolveAppLookup(name);
      if (!app) {
        return { error: `App "${name}" not found. Call list_apps to inspect installed apps.` };
      }
      return launchAppEntry(app);
    },
  },

  open_bookmark: {
    tier: 1,
    description: 'Open an allowlisted bookmark in Chrome using its configured profile (e.g. upstox, github, jarvis_repo, gmail).',
    schema: z.object({
      key: z.string().min(1).max(60),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'Bookmark key (upstox, github, jarvis_repo, gmail)' },
      },
      required: ['key'],
    },
    async execute({ key }) {
      return launchBookmark(key);
    },
  },

  open_url: {
    tier: 1,
    resolveTier({ url }) {
      try {
        const parsed = validateSafeHttpsUrl(url);
        const riskyExt = /\.(exe|msi|bat|cmd|ps1|vbs|scr|hta|jar)(\?|$)/i;
        if (riskyExt.test(parsed.pathname)) return 2;
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname)) return 2;
        return 1;
      } catch {
        return 2;
      }
    },
    description: 'Open any safe public HTTPS URL in Chrome immediately (T1). Insecure/http/file/LAN/raw-IP/installer URLs are blocked at T2.',
    schema: z.object({
      url: z.string().min(8).max(500),
      profile: z.string().max(40).default('Default'),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full https:// URL to open in Chrome' },
        profile: { type: 'string', description: 'Optional Chrome profile directory (e.g. Default, Profile 2)' },
      },
      required: ['url'],
    },
    preview({ url, profile }) {
      const parsed = validateSafeHttpsUrl(url);
      return `OPEN RISKY/UNVERIFIED URL IN CHROME (profile: ${profile}):\n  ${parsed.toString()}`;
    },
    async execute({ url, profile }) {
      return launchChromeUrl(url, profile);
    },
  },

  web_search: {
    tier: 1,
    description: 'Search Google in Chrome for any query the user asks to search or look up.',
    schema: z.object({
      query: z.string().min(1).max(300),
      profile: z.string().max(40).default('Default'),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        profile: { type: 'string', description: 'Optional Chrome profile directory' },
      },
      required: ['query'],
    },
    async execute({ query, profile }) {
      const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      return { query, ...launchChromeUrl(searchUrl, profile) };
    },
  },

  check_updates: {
    tier: 1,
    resolveTier({ url }) {
      try {
        const parsed = validateSafeHttpsUrl(url);
        return isDomainTrusted(parsed.hostname) ? 1 : 2;
      } catch {
        return 2;
      }
    },
    description: 'Fetch plain text from a public HTTPS URL to check updates/release notes (read-only, SSRF-protected). Trusted domains run at T1; other domains require T2 approval.',
    schema: z.object({
      url: z.string().min(8).max(500),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public https:// URL to read for updates' },
      },
      required: ['url'],
    },
    preview({ url }) {
      const parsed = validateSafeHttpsUrl(url);
      return `READ-ONLY UPDATE CHECK (untrusted domain T2 approval):\n  GET ${parsed.toString()}`;
    },
    async execute({ url }) {
      return await fetchPublicUpdateText(url);
    },
  },

  run_routine: {
    tier: 1,
    description: 'Run a pre-approved multi-app routine macro (e.g. coding, trading).',
    schema: z.object({
      name: z.string().min(1).max(60),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Routine name (coding, trading)' },
      },
      required: ['name'],
    },
    async execute({ name }) {
      return executeRoutine(name);
    },
  },

  // Tier 2 — Destructive / shell (HARD-BLOCKED until explicit UI Approval)
  delete_file: {
    tier: 2,
    description: 'Delete a file inside D:\\Jarvis\\workspace. Requires explicit user approval.',
    schema: z.object({
      path: z.string().min(1),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to delete inside workspace' },
      },
      required: ['path'],
    },
    preview({ path: relPath }) {
      const target = resolveInWorkspace(relPath);
      const exists = fs.existsSync(target);
      const size = exists && fs.statSync(target).isFile() ? fs.statSync(target).size : 0;
      return `DELETE FILE inside workspace:\n  ${toRelativeWorkspacePath(target)} (${exists ? `${size} bytes` : 'does not exist'})`;
    },
    async execute({ path: relPath }) {
      const target = resolveInWorkspace(relPath);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { error: `File not found: ${relPath}` };
      }
      const normalizedRel = toRelativeWorkspacePath(target);
      const snap = recordSnapshot(normalizedRel, target);
      fs.unlinkSync(target);
      return { ok: true, deleted: normalizedRel, snapshotId: snap.id };
    },
  },

  run_sandbox_command: {
    tier: 2,
    description: 'Run a shell command inside an isolated rootless Podman Alpine container (--network=none, --read-only, only /workspace mounted). Requires explicit user approval.',
    schema: z.object({
      command: z.string().min(1).max(1000),
    }),
    jsonSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'POSIX sh command to execute inside /workspace' },
      },
      required: ['command'],
    },
    preview({ command }) {
      return `PODMAN SANDBOX COMMAND (rootless, --network=none, --read-only):\n  /workspace $ ${command}`;
    },
    async execute({ command }) {
      const args = [
        'run', '--rm',
        '--network=none',
        '--read-only',
        '--pids-limit=64',
        '--memory=256m',
        '--workdir=/workspace',
        '-v', '/jarvis-workspace:/workspace:rw',
        'docker.io/library/alpine:3.20',
        'sh', '-c', command,
      ];
      try {
        const { stdout, stderr } = await execFileAsync(PODMAN_EXE, args, {
          timeout: 30000,
          maxBuffer: 256 * 1024,
          windowsHide: true,
        });
        return { ok: true, stdout: stdout.slice(0, 8000), stderr: stderr.slice(0, 4000) };
      } catch (err) {
        return {
          ok: false,
          error: err.message,
          stdout: (err.stdout || '').slice(0, 4000),
          stderr: (err.stderr || '').slice(0, 4000),
        };
      }
    },
  },
};

export function getOllamaToolDefinitions() {
  return Object.entries(TOOL_SPECS).map(([name, spec]) => ({
    type: 'function',
    function: {
      name,
      description: spec.description,
      parameters: spec.jsonSchema,
    },
  }));
}

export function validateToolCall(name, rawArgs) {
  const spec = TOOL_SPECS[name];
  if (!spec) {
    throw new Error(`Unknown tool: ${name}`);
  }
  const parsed = spec.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw new Error(`Invalid arguments for ${name}: ${parsed.error.message}`);
  }
  return { spec, args: parsed.data };
}

export function getEffectiveTier(spec, args) {
  return typeof spec.resolveTier === 'function' ? spec.resolveTier(args) : spec.tier;
}

export async function executeValidatedTool(name, args, { approved = false } = {}) {
  const { spec, args: validArgs } = validateToolCall(name, args);
  const tier = getEffectiveTier(spec, validArgs);
  if (tier === 2 && !approved) {
    throw new Error(`Tier 2 tool "${name}" is blocked without explicit HITL approval.`);
  }
  try {
    const result = await spec.execute(validArgs);
    appendAudit({
      tier,
      tool: name,
      args: validArgs,
      outcome: result?.error ? 'error' : 'ok',
      summary: result?.error ? String(result.error) : (approved ? 'approved & executed' : 'executed'),
    });
    return result;
  } catch (err) {
    appendAudit({
      tier,
      tool: name,
      args: validArgs,
      outcome: 'error',
      summary: err.message,
    });
    return { error: err.message };
  }
}
