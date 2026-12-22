import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash, createPublicKey, KeyObject, timingSafeEqual, verify } from 'node:crypto';
import { pathToFileURL } from 'node:url';

type SkillFile = { path: string; integrity: string; size: number };
type Skill = {
  manifestVersion?: number; name: string; version: string; description?: string;
  license?: string; entry?: string; files?: SkillFile[];
  forkedFrom?: { name: string; version: string; integrity?: string };
  dependencies?: string[]; repository?: string; integrity?: string;
  signature?: string; publicKey?: string;
  status: 'pending' | 'approved' | 'rejected'; score: number; changelog?: string[];
};
type Workspace = { id: string; name: string; active: boolean; apiKeyHashes: Set<string> };

// A workspace may only enter the state through code that embeds this server
// (tests, or a future identity-backed provisioning path). There is no HTTP
// or environment path that creates one: the entrypoint below seeds nothing,
// so no API key can be minted or obtained from a running server until real
// identity and authorized workspace creation exist.
// Inactive unless `active` is true: its API keys are recognized but cannot publish.
export type SeedWorkspace = { id: string; name?: string; active?: boolean; apiKeyHashes?: string[] };
export type SeedSkill = { skill: Skill; files?: Array<{ path: string; contentBase64: string }> };
export type ControlPlaneOptions = { publicBaseUrl?: string; seedWorkspaces?: SeedWorkspace[]; seedSkills?: SeedSkill[] };

// One documented name format for the registry and the CLI: lowercase,
// 1-64 chars, alphanumerics plus '.', '_' or '-', never starting or ending
// with a separator and never containing '..'. No '/', so a name can never
// break registry routes. Windows device names cannot be directories there.
export const SKILL_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;
export function validSkillName(name: unknown): name is string {
  return typeof name === 'string' && SKILL_NAME_PATTERN.test(name) && !name.includes('..') && !DEVICE_NAME.test(name);
}
// Strict SemVer 2.0.0. 'latest' is only a resolution selector, never a
// publishable or stored version.
export const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
export function validVersion(version: unknown): version is string {
  return typeof version === 'string' && version.length <= 128 && version !== 'latest' && SEMVER_PATTERN.test(version);
}
const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
// Canonical file order, covered by hashes and signatures. The locale is fixed:
// with the system default, a publisher in Danish and a server in English
// sorted 'aa' differently and valid bundles failed verification. Keep in sync
// with the CLI.
function comparePaths(a: string, b: string) { return a.localeCompare(b, 'en') || (a < b ? -1 : a > b ? 1 : 0); }
function sortedFiles(files: any[]) { return [...files].sort((a, b) => comparePaths(String(a.path), String(b.path))); }
function unsignedManifest(m: any) {
  return m.manifestVersion === 2
    ? { manifestVersion: 2, name: m.name, version: m.version, description: m.description, license: m.license, repository: m.repository, entry: m.entry, dependencies: m.dependencies || [], files: sortedFiles(m.files || []), forkedFrom: m.forkedFrom, integrity: m.integrity }
    : { name: m.name, version: m.version, repository: m.repository, entry: m.entry, integrity: m.integrity, dependencies: m.dependencies || [] };
}
// The key is not covered by the signature: accept only an Ed25519 key in SPKI
// PEM, with nothing around it, and store it re-exported.
function parsePublicKey(value: unknown): KeyObject | undefined {
  if (typeof value !== 'string' || !/^-----BEGIN PUBLIC KEY-----\s[A-Za-z0-9+/=\s]{1,200}-----END PUBLIC KEY-----\s*$/.test(value)) return undefined;
  try {
    const key = createPublicKey(value);
    return key.asymmetricKeyType === 'ed25519' ? key : undefined;
  } catch { return undefined; }
}
function verifyManifest(m: any, key: KeyObject) {
  // Exactly 64 bytes in base64url: the decoder ignores other text around
  // them, which would then be stored and served.
  const signature = Buffer.from(m.signature.slice(0, 100), 'base64url');
  if (signature.length !== 64 || signature.toString('base64url') !== m.signature) return false;
  try { return verify(null, Buffer.from(JSON.stringify(unsignedManifest(m))), key, signature); }
  catch { return false; }
}
const INTEGRITY_PATTERN = /^sha256-[a-f0-9]{64}$/;
function validIntegrity(value: unknown): value is string { return typeof value === 'string' && INTEGRITY_PATTERN.test(value); }
function hasOnlyKeys(value: object, keys: string[]) { return Object.keys(value).every(key => keys.includes(key)); }
// Every published field is stored and served to everyone: fixed types and
// bounded sizes, also for those that the signature covers.
function validManifestFields(m: any) {
  const text = (value: unknown, max: number) => value === undefined || (typeof value === 'string' && value.length <= max && !value.includes('\0'));
  return text(m.description, 2000) && text(m.license, 200) && text(m.repository, 500) && text(m.entry, 1000)
    && (m.dependencies === undefined || (Array.isArray(m.dependencies) && m.dependencies.length <= 100
      && m.dependencies.every((d: unknown) => typeof d === 'string' && d.length <= 200 && !d.includes('\0'))));
}
// Portable relative paths only. Besides traversal, reject what another
// system would write somewhere else, could not write, or would show as
// something different: ':' (NTFS streams), <>"|?*, control, invisible and
// bidirectional characters, segments ending in '.' or ' ' and Windows device
// names. '.git' (and its Windows short name) could make git run commands.
// Keep in sync with safeRelativePath() in the CLI.
const UNSAFE_CHARACTERS = /[\\:<>"|?*\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9¹²³])(\.|$)/i;
function safePath(path: any) {
  return typeof path === 'string' && path && path.length <= 1000 && !UNSAFE_CHARACTERS.test(path)
    && !path.startsWith('/') && path.toLowerCase() !== 'skillshub.json'
    && path.split('/').length <= 32 && path.split('/').every((part: string) => part && part !== '.' && part !== '..'
      && part.length <= 255 && !/[. ]$/.test(part) && !DEVICE_NAME.test(part) && !/^(\.git|git~\d+)$/i.test(part));
}
// Two paths that a case-insensitive file system would merge ('A' and 'a'), or
// a file where another path needs a directory ('a' and 'a/b').
function hasPathConflict(paths: string[]) {
  const key = (path: string) => path.normalize('NFC').toLowerCase();
  const files = new Set(paths.map(key));
  return files.size !== paths.length || paths.some(path => {
    const parts = key(path).split('/');
    return parts.some((_, i) => i > 0 && files.has(parts.slice(0, i).join('/')));
  });
}
const MAX_FILES = 1000;
type ContentFile = { path: string; contentBase64: string };
// Returns the content rebuilt from the verified bytes, never the request's
// own objects, or the reason to reject it.
function validateBundle(m: any, files: any): ContentFile[] | string {
  if (!Array.isArray(m.files) || m.files.length === 0 || !Array.isArray(files)) return 'content_bundle_required';
  if (m.files.length > MAX_FILES) return 'invalid_file_manifest';
  const meta = new Map<string, any>(); let total = 0;
  for (const f of m.files) {
    if (!safePath(f?.path) || meta.has(f.path) || !validIntegrity(f.integrity) || !hasOnlyKeys(f, ['path', 'integrity', 'size'])
      || !Number.isInteger(f.size) || f.size < 0 || f.size > 1048576) return 'invalid_file_manifest';
    meta.set(f.path, f); total += f.size;
  }
  if (hasPathConflict([...meta.keys()])) return 'invalid_file_manifest';
  if (total > 5242880) return 'skill_bundle_too_large';
  if (!meta.has(m.entry)) return 'entry_not_in_bundle';
  const bundleIntegrity = 'sha256-' + createHash('sha256').update(JSON.stringify(sortedFiles(m.files))).digest('hex');
  if (bundleIntegrity !== m.integrity) return 'bundle_integrity_mismatch';
  if (files.length !== meta.size) return 'bundle_file_count_mismatch';
  const content = new Map<string, ContentFile>();
  for (const f of files) {
    const expected = meta.get(f?.path);
    if (!expected || content.has(f.path) || typeof f.contentBase64 !== 'string') return 'invalid_content_bundle';
    const data = Buffer.from(f.contentBase64, 'base64');
    if (data.length !== expected.size || 'sha256-' + createHash('sha256').update(data).digest('hex') !== expected.integrity) return 'file_integrity_mismatch';
    content.set(f.path, { path: f.path, contentBase64: data.toString('base64') });
  }
  return [...content.values()];
}
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex'); }

export function createControlPlaneServer(options: ControlPlaneOptions = {}): Server {
  const port = Number(process.env.PORT || 8787);
  const base = options.publicBaseUrl || process.env.PUBLIC_BASE_URL || `http://localhost:${port}`;

  // Skills and bundles are keyed by name + version: publishing a new version
  // never replaces an earlier one, and a version can never be overwritten.
  const skillKey = (name: string, version: string) => `${name}\0${version}`;
  const skills = new Map<string, Skill>([
    [skillKey('agentic-awesome-skills', 'latest'), { name: 'agentic-awesome-skills', version: 'latest', description: 'Reusable skills for coding agents', dependencies: [], repository: 'https://github.com/sickn33/agentic-awesome-skills', status: 'approved', score: 98, changelog: ['seed import 2026-12-19'] }],
    [skillKey('knolo-core', 'latest'), { name: 'knolo-core', version: 'latest', description: 'Portable verifiable knowledge images over MCP', dependencies: [], repository: 'https://github.com/HiveForensics-AI/knolo-core', status: 'approved', score: 91, changelog: ['seed import 2026-12-19'] }],
    [skillKey('hexstrike-ai', 'latest'), { name: 'hexstrike-ai', version: 'latest', description: 'MCP bridge to security tools', dependencies: [], repository: 'https://github.com/0x4m4/hexstrike-ai', status: 'approved', score: 89, changelog: ['seed import 2026-12-19'] }],
  ]);
  const bundles = new Map<string, ContentFile[]>();
  // A name belongs to the workspace that published it first. Seeded names have
  // no owner and stay open, exactly as before.
  const nameOwners = new Map<string, string>();
  // Code-only seeding (tests / future provisioning); no HTTP path creates
  // skills or approves them, and the entrypoint seeds nothing.
  for (const seed of options.seedSkills || []) {
    if (!validSkillName(seed.skill?.name) || !validVersion(seed.skill?.version)) throw new Error('invalid_seed_skill');
    skills.set(skillKey(seed.skill.name, seed.skill.version), seed.skill);
    if (seed.files) bundles.set(skillKey(seed.skill.name, seed.skill.version), seed.files);
  }
  const workspaces = new Map<string, Workspace>();
  for (const seed of options.seedWorkspaces || []) {
    if (!WORKSPACE_ID_PATTERN.test(seed.id)) throw new Error(`invalid_seed_workspace_id: ${seed.id}`);
    const hashes = new Set<string>();
    for (const hash of seed.apiKeyHashes || []) {
      if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('invalid_seed_api_key_hash');
      hashes.add(hash);
    }
    workspaces.set(seed.id, { id: seed.id, name: seed.name || `Workspace ${seed.id}`, active: Boolean(seed.active), apiKeyHashes: hashes });
  }

  // Latest policy (no ?version=, or ?version=latest): most recently published
  // approved version if one exists, otherwise the most recently published
  // version, so a pending release never hides the last approved one.
  function resolveSkill(name: string, version?: string | null): Skill | undefined {
    if (version && version !== 'latest') return skills.get(skillKey(name, version));
    const all = [...skills.values()].filter(skill => skill.name === name);
    return [...all].reverse().find(skill => skill.status === 'approved') || all[all.length - 1];
  }
  function requireApiKey(req: IncomingMessage): Workspace | undefined {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return undefined;
    const presented = Buffer.from(tokenHash(token), 'hex');
    return [...workspaces.values()].find(ws => [...ws.apiKeyHashes].some(hash => {
      const stored = Buffer.from(hash, 'hex');
      return stored.length === presented.length && timingSafeEqual(stored, presented);
    }));
  }

  // CORS is explicit and read-only: only the public GET endpoints below are
  // readable cross-origin. Mutations get no CORS headers at all; CORS is
  // never a substitute for authentication.
  function isPublicRead(method: string, path: string) {
    return method === 'GET' && (path === '/healthz' || path === '/v1/registry/skills' || path.startsWith('/v1/registry/skills/'));
  }
  function json(res: ServerResponse, status: number, body: unknown, cors = false) {
    // First the text: a body that cannot be serialized must not leave a
    // response half written.
    const text = JSON.stringify(body);
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8' };
    if (cors) headers['access-control-allow-origin'] = '*';
    res.writeHead(status, headers);
    res.end(text);
  }
  async function body(req: IncomingMessage): Promise<any> {
    // Decode once, at the end: decoding each chunk breaks characters such as
    // 'ó' when they fall on a chunk boundary, and then the signature fails.
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of req) {
      chunks.push(chunk); size += chunk.length;
      if (size > 8388608) throw Object.assign(new Error('payload_too_large'), { status: 413 });
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { throw Object.assign(new Error('invalid_json'), { status: 400 }); }
  }
  // Every operation that needs identity or workspace ownership answers this
  // until a real identity system exists. Identifiers in the body
  // (ownerId, reviewerId, workspaceId, ...) prove nothing and are ignored;
  // no workspace is ever created implicitly.
  function authenticationNotAvailable(req: IncomingMessage, res: ServerResponse, detail: string) {
    req.resume();
    return json(res, 501, { error: 'authentication_not_available', detail });
  }

  async function router(req: IncomingMessage, res: ServerResponse) {
    let url: URL;
    try { url = new URL(req.url || '/', base); }
    catch { req.resume(); return json(res, 400, { error: 'invalid_request_url' }); }
    const path = url.pathname;
    const method = req.method || 'GET';

    if (method === 'OPTIONS') {
      // Preflight only for the public reads; mutations are not cross-origin.
      if (isPublicRead('GET', path)) {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-allow-headers': 'content-type',
        });
        return res.end();
      }
      return json(res, 404, { error: 'not_found' });
    }
    if (method === 'GET' && path === '/healthz') {
      return json(res, 200, { ok: true, service: 'skillshub-control-plane', date: '2026-12-19' }, true);
    }
    if (method === 'GET' && path === '/v1/registry/skills') {
      const names = [...new Set([...skills.values()].map(skill => skill.name))];
      // File lists are in each skill's own manifest: together they could be huge.
      const items = names.map(name => resolveSkill(name)!).sort((a, b) => b.score - a.score).map(({ files, ...item }) => item);
      return json(res, 200, { items }, true);
    }
    if (method === 'GET' && path.startsWith('/v1/registry/skills/')) {
      const rest = path.slice('/v1/registry/skills/'.length);
      const isContent = rest.endsWith('/content');
      let name: string;
      try { name = decodeURIComponent(isContent ? rest.slice(0, -'/content'.length) : rest); }
      catch { return json(res, 404, { error: 'skill_not_found' }, true); }
      if (!validSkillName(name)) return json(res, 404, { error: 'skill_not_found' }, true);
      const version = url.searchParams.get('version');
      if (version && version !== 'latest' && !validVersion(version)) {
        return json(res, 400, { error: 'invalid_skill_version' }, true);
      }
      const skill = resolveSkill(name, version);
      if (!skill) return json(res, 404, { error: 'skill_not_found' }, true);
      if (!isContent) return json(res, 200, { manifest: skill }, true);
      const files = bundles.get(skillKey(skill.name, skill.version));
      if (skill.status !== 'approved') {
        return json(res, 409, { error: 'skill_not_approved', status: skill.status, name: skill.name, version: skill.version, integrity: skill.integrity }, true);
      }
      return files
        ? json(res, 200, { name: skill.name, version: skill.version, integrity: skill.integrity, files }, true)
        : json(res, 404, { error: 'content_bundle_not_found' }, true);
    }

    if (method === 'POST' && path === '/v1/registry/skills') {
      // Publish stays protected. Because no key can be minted over HTTP (see
      // below), authenticated publishing is blocked in practice until real
      // identity and authorized workspace creation exist.
      const workspace = requireApiKey(req);
      if (!workspace) { req.resume(); return json(res, 401, { error: 'invalid_api_key' }); }
      // The key says who it is; only an active workspace may publish
      // (docs/architecture/identity-and-access.md).
      if (!workspace.active) { req.resume(); return json(res, 403, { error: 'workspace_inactive' }); }
      const input = await body(req);
      const m = input?.manifest;
      if (!m?.name || !m.version || typeof m.signature !== 'string' || !m.signature || !m.publicKey || !validIntegrity(m.integrity)) {
        return json(res, 400, { error: 'signed_manifest_required' });
      }
      if (!validSkillName(m.name)) return json(res, 400, { error: 'invalid_skill_name' });
      if (!validVersion(m.version)) return json(res, 400, { error: 'invalid_skill_version' });
      if (m.forkedFrom !== undefined && (!validSkillName(m.forkedFrom?.name) || !validVersion(m.forkedFrom?.version)
        || (m.forkedFrom.integrity !== undefined && !validIntegrity(m.forkedFrom.integrity)) || !hasOnlyKeys(m.forkedFrom, ['name', 'version', 'integrity']))) {
        return json(res, 400, { error: 'invalid_forked_from' });
      }
      if (!validManifestFields(m)) return json(res, 400, { error: 'invalid_manifest_field' });
      const publicKey = parsePublicKey(m.publicKey);
      if (!publicKey) return json(res, 400, { error: 'invalid_public_key' });
      if (!verifyManifest(m, publicKey)) return json(res, 400, { error: 'invalid_manifest_signature' });
      let content: ContentFile[] | undefined;
      if (m.manifestVersion === 2) {
        const result = validateBundle(m, input.files);
        if (typeof result === 'string') return json(res, 400, { error: result });
        content = result;
      } else if (m.manifestVersion !== undefined && m.manifestVersion !== 1) {
        return json(res, 400, { error: 'unsupported_manifest_version' });
      }
      // Contract (docs/architecture/api-contracts.md): a key of workspace A gets
      // a uniform 404 for resources of workspace B and changes nothing.
      const owner = nameOwners.get(m.name);
      if (owner !== undefined && owner !== workspace.id) return json(res, 404, { error: 'skill_not_found' });
      if (skills.has(skillKey(m.name, m.version))) return json(res, 409, { error: 'version_immutable' });
      // Store only what the signature covers. Any other field in the request
      // would be served next to signed data as if the author had signed it.
      const record: Skill = { ...(unsignedManifest(m) as any), signature: m.signature, publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(), status: 'pending', score: 50, changelog: [`published ${new Date().toISOString()}`] };
      skills.set(skillKey(m.name, m.version), record);
      nameOwners.set(m.name, workspace.id);
      if (content) bundles.set(skillKey(m.name, m.version), content);
      return json(res, 201, { skill: record, approvalUrl: `${base}/v1/skills/${encodeURIComponent(m.name)}/approval` });
    }

    // Blocked mutations: no identity system exists yet, so none of these may
    // create state, mint keys, unlock benefits, simulate payments or act on
    // a workspace named by the caller.
    if (method === 'POST' && path === '/v1/workspaces') {
      return authenticationNotAvailable(req, res, 'Creating a workspace requires an authenticated identity, which this MVP does not have yet; no workspace was created.');
    }
    if (method === 'POST' && /^\/v1\/workspaces\/[^/]+\/api-keys$/.test(path)) {
      return authenticationNotAvailable(req, res, 'Minting an API key requires an authenticated identity with ownership of the workspace, which this MVP does not have yet; no key was created.');
    }
    if (method === 'POST' && path === '/v1/activation') {
      return authenticationNotAvailable(req, res, 'Registering an activation requires an authenticated workspace identity, which this MVP does not have yet; nothing was registered.');
    }
    if (method === 'POST' && path === '/v1/forks') {
      return authenticationNotAvailable(req, res, 'Registering a fork requires an authenticated workspace identity, which this MVP does not have yet; nothing was registered.');
    }
    if (method === 'POST' && path === '/v1/invites') {
      return authenticationNotAvailable(req, res, 'Registering invites or unlocking benefits requires an authenticated workspace identity, which this MVP does not have yet; nothing was registered.');
    }
    if (method === 'POST' && /^\/v1\/workspaces\/[^/]+\/rollback$/.test(path)) {
      return authenticationNotAvailable(req, res, 'Rollback requires authenticated owner and reviewer identities, which this MVP does not have yet; nothing was rolled back.');
    }
    if (method === 'POST' && path === '/v1/billing/checkout') {
      return authenticationNotAvailable(req, res, 'Checkout is not available: there is no authenticated identity and no payment provider connected; no checkout was created.');
    }
    if (method === 'GET' && path === '/v1/metrics') {
      return authenticationNotAvailable(req, res, 'Metrics require an authenticated admin identity, which this MVP does not have yet.');
    }
    if (method === 'POST' && /^\/v1\/skills\/[^/]+\/approval$/.test(path)) {
      let name: string;
      try { name = decodeURIComponent(path.split('/')[3]); }
      catch { req.resume(); return json(res, 404, { error: 'skill_not_found' }); }
      const version = url.searchParams.get('version');
      if (version && version !== 'latest' && !validVersion(version)) { req.resume(); return json(res, 400, { error: 'invalid_skill_version' }); }
      const skill = validSkillName(name) ? resolveSkill(name, version) : undefined;
      if (!skill) { req.resume(); return json(res, 404, { error: 'skill_not_found' }); }
      req.resume();
      return json(res, 501, {
        error: 'authentication_not_available', status: skill.status, name: skill.name, version: skill.version,
        detail: 'Approval requires an authenticated maintainer identity, which this MVP does not have yet; the skill status was not changed.',
      });
    }
    if (method === 'GET' && /^\/w\/[^/]+\/badge$/.test(path)) {
      let id: string;
      try { id = decodeURIComponent(path.split('/')[2]); } catch { return json(res, 404, { error: 'workspace_not_found' }); }
      // Strict id format plus existence, without ever creating the workspace
      // or reflecting the requested id back into HTML.
      const ws = WORKSPACE_ID_PATTERN.test(id) ? workspaces.get(id) : undefined;
      if (!ws) return json(res, 404, { error: 'workspace_not_found' });
      const href = escapeHtml(`${base}/w/${encodeURIComponent(ws.id)}/invite`);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      });
      return res.end(`<a href="${href}" style="font-family:system-ui">SkillsHub ${ws.active ? 'active' : 'preview'} · invita a un maintainer para activar producción verificada y rollback</a>`);
    }
    return json(res, 404, { error: 'not_found' });
  }

  return createServer((req, res) => router(req, res).catch((err: any) => {
    if (res.headersSent) return void res.destroy();
    json(res, err.status || 500, { error: err.status ? err.message : 'internal_error' });
  }));
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const port = Number(process.env.PORT || 8787);
  const base = process.env.PUBLIC_BASE_URL || `http://localhost:${port}`;
  createControlPlaneServer().listen(port, () => console.log(`SkillsHub control plane listening on ${base}`));
}
