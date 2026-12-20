import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, randomUUID, createHash, verify } from 'node:crypto';

const port = Number(process.env.PORT || 8787);
const base = process.env.PUBLIC_BASE_URL || `http://localhost:${port}`;

type Skill = { name: string; version: string; description?: string; dependencies?: string[]; repository?: string; integrity?: string; signature?: string; publicKey?: string; status: 'pending'|'approved'|'rejected'; ownerId?: string; reviewerId?: string; changelog?: string[]; score: number; };
type Workspace = { id: string; name: string; ownerId: string; reviewerId?: string; plan: 'founding'|'business'|'free'; apiKeys: Map<string, {hash: string; label: string; createdAt: string}>; installed: Map<string, string>; active: boolean; lastSync?: string; invites: number; acceptedInvites: number; };

const skills = new Map<string, Skill>([
  ['agentic-awesome-skills', {name:'agentic-awesome-skills', version:'latest', description:'Reusable skills for coding agents', dependencies:[], repository:'https://github.com/sickn33/agentic-awesome-skills', status:'approved', score:98, changelog:['seed import 2026-12-19']}],
  ['knolo-core', {name:'knolo-core', version:'latest', description:'Portable verifiable knowledge images over MCP', dependencies:[], repository:'https://github.com/HiveForensics-AI/knolo-core', status:'approved', score:91, changelog:['seed import 2026-12-19']}],
  ['hexstrike-ai', {name:'hexstrike-ai', version:'latest', description:'MCP bridge to security tools', dependencies:[], repository:'https://github.com/0x4m4/hexstrike-ai', status:'approved', score:89, changelog:['seed import 2026-12-19']}]
]);
const workspaces = new Map<string, Workspace>();
const events: Array<Record<string, unknown>> = [];

function json(res: ServerResponse, status: number, body: unknown) { res.writeHead(status, {'content-type':'application/json; charset=utf-8', 'access-control-allow-origin':'*'}); res.end(JSON.stringify(body)); }
async function body(req: IncomingMessage): Promise<any> { let raw=''; for await (const chunk of req) { raw += chunk; if (raw.length > 1048576) throw Object.assign(new Error('payload_too_large'),{status:413}); } if (!raw) return {}; try { return JSON.parse(raw); } catch { throw Object.assign(new Error('invalid_json'),{status:400}); } }
function verifyManifest(m:any) { const unsigned={name:m.name,version:m.version,repository:m.repository,entry:m.entry,integrity:m.integrity,dependencies:m.dependencies||[]}; try { return verify(null,Buffer.from(JSON.stringify(unsigned)),m.publicKey,Buffer.from(m.signature,'base64url')); } catch { return false; } }
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex'); }
function getWorkspace(id: string) { let ws = workspaces.get(id); if (!ws) { ws = {id, name:`Workspace ${id}`, ownerId:'demo-owner', plan:'free', apiKeys:new Map(), installed:new Map(), active:false, invites:0, acceptedInvites:0}; workspaces.set(id, ws); } return ws; }
function requireApiKey(req: IncomingMessage) { const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''); return [...workspaces.values()].find(ws => [...ws.apiKeys.values()].some(k => k.hash === tokenHash(token))); }

async function router(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url || '/', base); const path = url.pathname; const method = req.method || 'GET';
  if (method === 'OPTIONS') return json(res, 204, {});
  if (path === '/healthz') return json(res, 200, {ok:true, service:'skillshub-control-plane', date:'2026-12-19'});
  if (method === 'GET' && path.startsWith('/v1/registry/skills/')) {
    const name = decodeURIComponent(path.slice('/v1/registry/skills/'.length)); const skill = skills.get(name); return skill ? json(res, 200, {manifest:skill}) : json(res, 404, {error:'skill_not_found'});
  }
  if (method === 'GET' && path === '/v1/registry/skills') return json(res, 200, {items:[...skills.values()].sort((a,b)=>b.score-a.score)});
  if (method === 'POST' && path === '/v1/registry/skills') {
    const input = await body(req); const m = input.manifest; if (!m?.name || !m?.version || !m?.signature || !m?.publicKey || !/^sha256-[a-f0-9]{64}$/.test(m.integrity||'')) return json(res, 400, {error:'signed_manifest_required'}); if (!verifyManifest(m)) return json(res,400,{error:'invalid_manifest_signature'}); const existing=skills.get(m.name); if (existing && existing.version===m.version) return json(res,409,{error:'version_immutable'});
    const record: Skill = {...m, status:'pending', score:50, changelog:[`published ${new Date().toISOString()}`]}; skills.set(m.name, record);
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
    const name = decodeURIComponent(path.split('/')[3]); const input = await body(req); const skill = skills.get(name); if (!skill) return json(res,404,{error:'skill_not_found'}); skill.ownerId = input.ownerId; skill.reviewerId = input.reviewerId; if (!skill.ownerId || !skill.reviewerId || skill.ownerId===skill.reviewerId) return json(res,409,{error:'owner_and_distinct_reviewer_required',status:'pending'}); skill.status = input.decision==='rejected' ? 'rejected' : 'approved'; return json(res,200,{status:skill.status, productionUnlocked:skill.status === 'approved'});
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
