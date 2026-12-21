import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, randomUUID, createHash, verify } from 'node:crypto';

const port = Number(process.env.PORT || 8787);
const base = process.env.PUBLIC_BASE_URL || `http://localhost:${port}`;

type SkillFile = { path: string; integrity: string; size: number };
type Skill = { manifestVersion?: number; name: string; version: string; description?: string; license?: string; entry?: string; files?: SkillFile[]; forkedFrom?: {name:string;version:string;integrity?:string}; dependencies?: string[]; repository?: string; integrity?: string; signature?: string; publicKey?: string; status: 'pending'|'approved'|'rejected'; ownerId?: string; reviewerId?: string; changelog?: string[]; score: number; };
type Workspace = { id: string; name: string; ownerId: string; reviewerId?: string; plan: 'founding'|'business'|'free'; apiKeys: Map<string, {hash: string; label: string; createdAt: string}>; installed: Map<string, string>; active: boolean; lastSync?: string; invites: number; acceptedInvites: number; };

// Skills and bundles are keyed by name + version: publishing a new version
// never replaces an earlier one, and a version can never be overwritten.
const skillKey = (name: string, version: string) => `${name}\0${version}`;
const skills = new Map<string, Skill>([
  [skillKey('agentic-awesome-skills','latest'), {name:'agentic-awesome-skills', version:'latest', description:'Reusable skills for coding agents', dependencies:[], repository:'https://github.com/sickn33/agentic-awesome-skills', status:'approved', score:98, changelog:['seed import 2026-12-19']}],
  [skillKey('knolo-core','latest'), {name:'knolo-core', version:'latest', description:'Portable verifiable knowledge images over MCP', dependencies:[], repository:'https://github.com/HiveForensics-AI/knolo-core', status:'approved', score:91, changelog:['seed import 2026-12-19']}],
  [skillKey('hexstrike-ai','latest'), {name:'hexstrike-ai', version:'latest', description:'MCP bridge to security tools', dependencies:[], repository:'https://github.com/0x4m4/hexstrike-ai', status:'approved', score:89, changelog:['seed import 2026-12-19']}]
]);
// Latest policy (no explicit ?version=): the most recently published approved
// version if one exists, otherwise the most recently published version, so a
// pending release never hides the last approved one from installers.
function resolveSkill(name: string, version?: string|null): Skill|undefined {
  if (version) return skills.get(skillKey(name, version));
  const all = [...skills.values()].filter(skill => skill.name === name);
  return [...all].reverse().find(skill => skill.status === 'approved') || all[all.length - 1];
}
const workspaces = new Map<string, Workspace>();
const events: Array<Record<string, unknown>> = [];
const bundles = new Map<string, Array<{path:string;contentBase64:string}>>();

function json(res: ServerResponse, status: number, body: unknown) { res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'access-control-allow-origin':'*'}); res.end(JSON.stringify(body)); }
async function body(req: IncomingMessage): Promise<any> { let raw=''; for await (const chunk of req) { raw += chunk; if (raw.length > 8388608) throw Object.assign(new Error('payload_too_large'),{status:413}); } if (!raw) return {}; try { return JSON.parse(raw); } catch { throw Object.assign(new Error('invalid_json'),{status:400}); } }
function sortedFiles(files:any[]) { return [...files].sort((a,b)=>String(a.path).localeCompare(String(b.path))); }
function unsignedManifest(m:any) { return m.manifestVersion===2
  ? {manifestVersion:2,name:m.name,version:m.version,description:m.description,license:m.license,repository:m.repository,entry:m.entry,dependencies:m.dependencies||[],files:sortedFiles(m.files||[]),forkedFrom:m.forkedFrom,integrity:m.integrity}
  : {name:m.name,version:m.version,repository:m.repository,entry:m.entry,integrity:m.integrity,dependencies:m.dependencies||[]}; }
function verifyManifest(m:any) { try { return verify(null,Buffer.from(JSON.stringify(unsignedManifest(m))),m.publicKey,Buffer.from(m.signature,'base64url')); } catch { return false; } }
function safePath(path:any) { return typeof path==='string' && path && !path.includes('\\') && !path.includes('\0') && !path.startsWith('/') && !/^[a-zA-Z]:/.test(path) && path!=='skillshub.json' && path.split('/').every((part:string)=>part && part!=='.' && part!=='..'); }
function validateBundle(m:any, files:any): string|null {
  if (!Array.isArray(m.files) || m.files.length===0 || !Array.isArray(files)) return 'content_bundle_required';
  const meta=new Map<string,any>(); let total=0;
  for (const f of m.files) { if (!safePath(f?.path) || meta.has(f.path) || !/^sha256-[a-f0-9]{64}$/.test(f.integrity||'') || !Number.isInteger(f.size) || f.size<0 || f.size>1048576) return 'invalid_file_manifest'; meta.set(f.path,f); total+=f.size; }
  if (total>5242880) return 'skill_bundle_too_large';
  if (!meta.has(m.entry)) return 'entry_not_in_bundle';
  const bundleIntegrity='sha256-'+createHash('sha256').update(JSON.stringify(sortedFiles(m.files))).digest('hex');
  if (bundleIntegrity!==m.integrity) return 'bundle_integrity_mismatch';
  if (files.length!==meta.size) return 'bundle_file_count_mismatch';
  const seen=new Set<string>();
  for (const f of files) { const expected=meta.get(f?.path); if (!expected || seen.has(f.path) || typeof f.contentBase64!=='string') return 'invalid_content_bundle'; seen.add(f.path);
    const data=Buffer.from(f.contentBase64,'base64'); if (data.length!==expected.size || 'sha256-'+createHash('sha256').update(data).digest('hex')!==expected.integrity) return 'file_integrity_mismatch'; }
  return null;
}
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex'); }
function getWorkspace(id: string) { let ws = workspaces.get(id); if (!ws) { ws = {id, name:`Workspace ${id}`, ownerId:'demo-owner', plan:'free', apiKeys:new Map(), installed:new Map(), active:false, invites:0, acceptedInvites:0}; workspaces.set(id, ws); } return ws; }
function requireApiKey(req: IncomingMessage) { const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''); return [...workspaces.values()].find(ws => [...ws.apiKeys.values()].some(k => k.hash === tokenHash(token))); }

async function router(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', base); const path = url.pathname; const method = req.method || 'GET';
  if (method === 'OPTIONS') return json(res, 204, {});
  if (path === '/healthz') return json(res, 200, {ok:true, service:'skillshub-control-plane', date:'2026-12-19'});
  if (method === 'GET' && path.startsWith('/v1/registry/skills/') && path.endsWith('/content')) {
    const name = decodeURIComponent(path.slice('/v1/registry/skills/'.length, -'/content'.length)); const skill = resolveSkill(name, url.searchParams.get('version'));
    if (!skill) return json(res, 404, {error:'skill_not_found'});
    const files = bundles.get(skillKey(skill.name, skill.version));
    if (skill.status !== 'approved') return json(res, 409, {error:'skill_not_approved', status:skill.status, name:skill.name, version:skill.version, integrity:skill.integrity});
    return files ? json(res, 200, {name:skill.name, version:skill.version, integrity:skill.integrity, files}) : json(res, 404, {error:'content_bundle_not_found'});
  }
  if (method === 'GET' && path.startsWith('/v1/registry/skills/')) {
    const name = decodeURIComponent(path.slice('/v1/registry/skills/'.length)); const skill = resolveSkill(name, url.searchParams.get('version')); return skill ? json(res, 200, {manifest:skill}) : json(res, 404, {error:'skill_not_found'});
  }
  if (method === 'GET' && path === '/v1/registry/skills') { const names=[...new Set([...skills.values()].map(skill=>skill.name))]; return json(res, 200, {items:names.map(name=>resolveSkill(name)!).sort((a,b)=>b.score-a.score)}); }
  if (method === 'POST' && path === '/v1/registry/skills') {
    if (!requireApiKey(req)) return json(res, 401, {error:'invalid_api_key'});
    const input = await body(req); const m = input.manifest; if (!m?.name || !m?.version || !m?.signature || !m?.publicKey || !/^sha256-[a-f0-9]{64}$/.test(m.integrity||'')) return json(res, 400, {error:'signed_manifest_required'}); if (!verifyManifest(m)) return json(res,400,{error:'invalid_manifest_signature'});
    if (m.manifestVersion===2) { const bundleError=validateBundle(m,input.files); if (bundleError) return json(res,400,{error:bundleError}); }
    else if (m.manifestVersion!==undefined && m.manifestVersion!==1) return json(res,400,{error:'unsupported_manifest_version'});
    if (skills.has(skillKey(m.name, m.version))) return json(res,409,{error:'version_immutable'});
    const record: Skill = {...m, status:'pending', score:50, changelog:[`published ${new Date().toISOString()}`]}; skills.set(skillKey(m.name, m.version), record);
    if (m.manifestVersion===2) bundles.set(skillKey(m.name, m.version), input.files);
    events.push({type:'skill.published', name:m.name, at:new Date().toISOString()}); return json(res, 201, {skill:record, approvalUrl:`${base}/v1/skills/${encodeURIComponent(m.name)}/approval`});
  }
  if (method === 'POST' && path === '/v1/workspaces') {
    const input = await body(req); const id = randomUUID(); const ws: Workspace = {id, name:input.name || `Workspace ${id.slice(0,8)}`, ownerId:input.ownerId || 'demo-owner', reviewerId:input.reviewerId, plan:'free', apiKeys:new Map(), installed:new Map(), active:false, invites:0, acceptedInvites:0}; workspaces.set(id, ws); return json(res, 201, {id, name:ws.name, badgeUrl:`${base}/w/${id}/badge`});
  }
  if (method === 'POST' && path.match(/^\/v1\/workspaces\/[^/]+\/api-keys$/)) {
    const id = path.split('/')[3]; const ws = getWorkspace(id); const token = `sh_${randomBytes(24).toString('base64url')}`; ws.apiKeys.set(randomUUID(), {hash:tokenHash(token), label:(await body(req)).label || 'default', createdAt:new Date().toISOString()}); return json(res, 201, {apiKey:token, warning:'Store this key once; only its hash is retained.'});
  }
  if (method === 'POST' && path === '/v1/activation') {
    const input = await body(req); const ws = getWorkspace(input.workspaceId || 'demo'); ws.installed.set(input.skill, input.version); ws.active = true; ws.lastSync = new Date().toISOString(); events.push({type:'workspace.activated', workspaceId:ws.id, skill:input.skill, at:ws.lastSync}); return json(res, 200, {active:true, workspaceId:ws.id, badgeUrl:`${base}/w/${ws.id}/badge`});
  }
  if (method === 'POST' && path === '/v1/forks') {
    const input = await body(req); const ws = getWorkspace(input.workspaceId || 'demo'); events.push({type:'skill.forked', workspaceId:ws.id, source:input.source, at:new Date().toISOString()}); return json(res, 201, {forked:true, cycleTarget:`${base}/v1/registry/skills`});
  }
  if (method === 'POST' && path === '/v1/invites') {
    const input = await body(req); const ws = getWorkspace(input.workspaceId); ws.invites += 1; const accepted = Boolean(input.accepted); if (accepted) ws.acceptedInvites += 1; return json(res, 200, {invites:ws.invites, acceptedInvites:ws.acceptedInvites, kFactor: ws.invites ? ws.acceptedInvites / ws.invites * 5 : 0, unlocks: ws.acceptedInvites >= 1 ? ['verified-signature','private-sync','premium-connectors-14d'] : []});
  }
  if (method === 'POST' && path.match(/^\/v1\/skills\/[^/]+\/approval$/)) {
    const name = decodeURIComponent(path.split('/')[3]); await body(req); const skill = resolveSkill(name, url.searchParams.get('version')); if (!skill) return json(res,404,{error:'skill_not_found'});
    // No identity system exists yet, so ownerId/reviewerId in the body prove
    // nothing. Approval stays disabled (skill remains in its current status)
    // until authenticated maintainer identity + authorization are implemented.
    return json(res,501,{error:'authentication_not_available', status:skill.status, name:skill.name, version:skill.version, detail:'Approval requires an authenticated maintainer identity, which this MVP does not have yet; the skill status was not changed.'});
  }
  if (method === 'POST' && path.match(/^\/v1\/workspaces\/[^/]+\/rollback$/)) {
    const id = path.split('/')[3]; const ws = getWorkspace(id); if (!ws.ownerId || !ws.reviewerId) return json(res, 409, {error:'owner_and_reviewer_required'}); const input=await body(req); events.push({type:'rollback', workspaceId:id, skill:input.skill, targetVersion:input.targetVersion, at:new Date().toISOString()}); return json(res,200,{rolledBack:true, targetVersion:input.targetVersion});
  }
  if (method === 'POST' && path.match(/^\/v1\/billing\/checkout$/)) { const input=await body(req); const price=input.plan === 'business' ? 499 : 99; return json(res,200,{checkoutUrl:`${base}/billing/mock-checkout?workspace=${encodeURIComponent(input.workspaceId)}&plan=${input.plan || 'founding'}&price=${price}`, price}); }
  if (method === 'GET' && path.match(/^\/w\/[^/]+\/badge$/)) { const id = path.split('/')[2]; const ws=getWorkspace(id); res.writeHead(200, {'content-type':'text/html; charset=utf-8'}); return res.end(`<a href="${base}/w/${id}/invite" style="font-family:system-ui">SkillsHub ${ws.active ? 'active' : 'preview'} · invita a un maintainer para activar producción verificada y rollback</a>`); }
  if (method === 'GET' && path === '/v1/metrics') { const active=[...workspaces.values()].filter(w=>w.active).length; return json(res,200,{activeWorkspaces:active, installs:[...workspaces.values()].reduce((n,w)=>n+w.installed.size,0), invites:[...workspaces.values()].reduce((n,w)=>n+w.invites,0), events:events.length}); }
  return json(res, 404, {error:'not_found'});
}

createServer((req,res)=>router(req,res).catch((err:any)=>json(res,err.status||500,{error:err.status?err.message:'internal_error'}))).listen(port,()=>console.log(`SkillsHub control plane listening on ${base}`));
