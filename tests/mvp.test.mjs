import test from 'node:test'; import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,sign,createHash,randomBytes} from 'node:crypto';
import {createControlPlaneServer} from '../packages/control-plane/dist/server.js';
const port=18787, base=`http://127.0.0.1:${port}`;
// No HTTP path can mint a key, so the valid-key paths are tested by seeding
// a workspace through code (hash only; the key itself is generated per run
// and never stored in the repo). The production entrypoint seeds nothing.
const seededKey='test-'+randomBytes(24).toString('base64url');
let server;
test.before(async()=>{server=createControlPlaneServer({publicBaseUrl:base,seedWorkspaces:[{id:'test-workspace',active:true,apiKeyHashes:[createHash('sha256').update(seededKey).digest('hex')]},{id:'idle-workspace'}]});
 await new Promise(ok=>server.listen(port,'127.0.0.1',ok))});
test.after(()=>server.close());
async function apiKey(){return seededKey}
test('health and registry',async()=>{assert.equal((await (await fetch(base+'/healthz')).json()).ok,true);
 const items=(await (await fetch(base+'/v1/registry/skills')).json()).items; assert.ok(items.length>=3)});
test('signed publish pending, immutable, anonymous approval impossible',async()=>{
 const pair=generateKeyPairSync('ed25519'); const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
 const unsigned={name:'test-skill',version:'0.1.0',repository:undefined,entry:'README.md',integrity:'sha256-'+createHash('sha256').update('x').digest('hex'),dependencies:[]};
 const manifest={...unsigned,signature:sign(null,Buffer.from(JSON.stringify(unsigned)),pair.privateKey).toString('base64url'),publicKey:pub};
 let res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({manifest})});
 assert.equal(res.status,401); assert.equal((await res.json()).error,'invalid_api_key');
 res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer invalid'},body:JSON.stringify({manifest})});
 assert.equal(res.status,401);
 const auth={authorization:`Bearer ${await apiKey()}`};
 res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',...auth},body:JSON.stringify({manifest})});
 assert.equal(res.status,201); assert.equal((await res.json()).skill.status,'pending');
 res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',...auth},body:JSON.stringify({manifest})}); assert.equal(res.status,409);
 for(const decision of ['approved','rejected']){res=await fetch(base+'/v1/skills/test-skill/approval',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ownerId:'a',reviewerId:'b',decision})}); assert.equal(res.status,501); const b=await res.json(); assert.equal(b.error,'authentication_not_available'); assert.equal(b.status,'pending')}
 const m=(await (await fetch(base+'/v1/registry/skills/test-skill')).json()).manifest; assert.equal(m.status,'pending')});
test('invalid json is 400',async()=>{const res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{authorization:`Bearer ${seededKey}`},body:'{'}); assert.equal(res.status,400)});
test('seeds and schema contracts',async()=>{const seeds=JSON.parse(await readFile('seeds/skills.json','utf8'));
 const list=Array.isArray(seeds)?seeds:seeds.items; assert.ok(list.length>0);
 const schema=await readFile('db/schema.sql','utf8'); assert.match(schema,/owner_id <> reviewer_id/); assert.match(schema,/'approval','rollback','billing'/)}); 
test('registry lists skills by descending score',async()=>{
 const pair=generateKeyPairSync('ed25519'); const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
 const unsigned={name:'zz-late-arrival',version:'0.1.0',entry:'README.md',integrity:'sha256-'+createHash('sha256').update('z').digest('hex'),dependencies:[]};
 const manifest={...unsigned,signature:sign(null,Buffer.from(JSON.stringify(unsigned)),pair.privateKey).toString('base64url'),publicKey:pub};
 let res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${await apiKey()}`},body:JSON.stringify({manifest})});
 assert.equal(res.status,201);
 const items=(await (await fetch(base+'/v1/registry/skills')).json()).items;
 assert.deepEqual(items.map(i=>i.score),items.map(i=>i.score).sort((a,b)=>b-a));
 assert.deepEqual(items.map(i=>i.name).slice(0,3),['agentic-awesome-skills','knolo-core','hexstrike-ai']);
 assert.ok(items.some(i => i.name === 'zz-late-arrival' && i.score === 50))});

test('mutations without identity are blocked and badge cannot reflect HTML',async()=>{
 const post=(path,body={})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 // 1-3: no workspace creation, no key minting, not even for a foreign id,
 // and body identifiers prove nothing.
 for(const [path,body] of [
   ['/v1/workspaces',{name:'x',ownerId:'a',reviewerId:'b'}],
   ['/v1/workspaces/test-workspace/api-keys',{label:'x'}],
   ['/v1/workspaces/someone-elses-workspace/api-keys',{label:'x',ownerId:'a'}],
   // 7-11: activation, forks, invites, rollback and checkout stay blocked.
   ['/v1/activation',{workspaceId:'test-workspace',skill:'test-skill',version:'0.1.0'}],
   ['/v1/forks',{workspaceId:'test-workspace',source:'test-skill'}],
   ['/v1/invites',{workspaceId:'test-workspace',accepted:true}],
   ['/v1/workspaces/test-workspace/rollback',{skill:'test-skill',targetVersion:'0.1.0',ownerId:'a',reviewerId:'b'}],
   ['/v1/billing/checkout',{workspaceId:'test-workspace',plan:'founding'}],
 ]){
   const res=await post(path,body);
   assert.equal(res.status,501,path);
   assert.equal((await res.json()).error,'authentication_not_available',path);
   assert.equal(res.headers.get('access-control-allow-origin'),null,path);
 }
 const metrics=await fetch(base+'/v1/metrics');
 assert.equal(metrics.status,501);
 // Public reads keep explicit read-only CORS.
 const registry=await fetch(base+'/v1/registry/skills');
 assert.equal(registry.headers.get('access-control-allow-origin'),'*');
 // 12-13: badge 404s for unknown workspaces and never reflects markup.
 let res=await fetch(base+'/w/does-not-exist/badge');
 assert.equal(res.status,404);
 const malicious=encodeURIComponent('"><script>alert(1)</script>');
 res=await fetch(`${base}/w/${malicious}/badge`);
 assert.equal(res.status,404);
 const text=await res.text();
 assert.doesNotMatch(text,/<script>/);
 assert.doesNotMatch(text,/alert/);
 res=await fetch(base+'/w/idle-workspace/badge');
 assert.equal(res.status,200);
 assert.match(await res.text(),/SkillsHub preview/);
 // The blocked calls created nothing: badge for the foreign id still 404s.
 res=await fetch(base+'/w/someone-elses-workspace/badge');
 assert.equal(res.status,404);
});

test('publish rejects invalid name, invalid version and latest',async()=>{
 const pair=generateKeyPairSync('ed25519'); const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
 const publish=async(name,version)=>{
   const unsigned={name,version,entry:'README.md',integrity:'sha256-'+createHash('sha256').update(name+version).digest('hex'),dependencies:[]};
   const manifest={...unsigned,signature:sign(null,Buffer.from(JSON.stringify(unsigned)),pair.privateKey).toString('base64url'),publicKey:pub};
   return fetch(base+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${seededKey}`},body:JSON.stringify({manifest})});
 };
 // 14-16
 let res=await publish('Bad/Name','1.0.0');
 assert.equal(res.status,400); assert.equal((await res.json()).error,'invalid_skill_name');
 res=await publish('good-name','not-semver');
 assert.equal(res.status,400); assert.equal((await res.json()).error,'invalid_skill_version');
 res=await publish('good-name','latest');
 assert.equal(res.status,400); assert.equal((await res.json()).error,'invalid_skill_version');
 // Nothing invalid was stored.
 assert.equal((await fetch(base+'/v1/registry/skills/good-name')).status,404);
});

test('?version=latest resolves latest approved, else latest published; explicit stays exact',async()=>{
 // Approved 1.0.0 seeded through code only (no HTTP approval exists);
 // a newer pending 2.0.0 is then published over HTTP.
 const approved={name:'latest-skill',version:'1.0.0',status:'approved',score:50,integrity:'sha256-'+createHash('sha256').update('v1').digest('hex'),entry:'SKILL.md',dependencies:[]};
 const srv=createControlPlaneServer({publicBaseUrl:'http://127.0.0.1:18789',
   seedWorkspaces:[{id:'test-workspace',active:true,apiKeyHashes:[createHash('sha256').update(seededKey).digest('hex')]}],
   seedSkills:[{skill:approved,files:[{path:'SKILL.md',contentBase64:Buffer.from('# v1\n').toString('base64')}]}]});
 await new Promise(ok=>srv.listen(18789,'127.0.0.1',ok));
 const b='http://127.0.0.1:18789';
 try{
  const pair=generateKeyPairSync('ed25519'); const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
  const publish=async(name,version)=>{
    const unsigned={name,version,entry:'README.md',integrity:'sha256-'+createHash('sha256').update(name+version).digest('hex'),dependencies:[]};
    const manifest={...unsigned,signature:sign(null,Buffer.from(JSON.stringify(unsigned)),pair.privateKey).toString('base64url'),publicKey:pub};
    const res=await fetch(b+'/v1/registry/skills',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${seededKey}`},body:JSON.stringify({manifest})});
    assert.equal(res.status,201); return manifest;
  };
  await publish('latest-skill','2.0.0'); // pending, newer than approved
  // 1: latest -> last approved, not the pending 2.0.0 and not a literal key.
  let m=(await (await fetch(b+'/v1/registry/skills/latest-skill?version=latest')).json()).manifest;
  assert.equal(m.version,'1.0.0'); assert.equal(m.status,'approved');
  // Content with ?version=latest serves that same approved bundle.
  let res=await fetch(b+'/v1/registry/skills/latest-skill/content?version=latest');
  assert.equal(res.status,200); let body=await res.json();
  assert.equal(body.version,'1.0.0'); assert.equal(body.integrity,approved.integrity);
  assert.equal(Buffer.from(body.files[0].contentBase64,'base64').toString(),'# v1\n');
  // 5: explicit version resolves exactly that version.
  m=(await (await fetch(b+'/v1/registry/skills/latest-skill?version=2.0.0')).json()).manifest;
  assert.equal(m.version,'2.0.0'); assert.equal(m.status,'pending');
  res=await fetch(b+'/v1/registry/skills/latest-skill/content?version=2.0.0');
  assert.equal(res.status,409); assert.equal((await res.json()).version,'2.0.0');
  // 2: no approved version -> latest published.
  await publish('pending-only','1.0.0');
  await publish('pending-only','2.0.0');
  m=(await (await fetch(b+'/v1/registry/skills/pending-only?version=latest')).json()).manifest;
  assert.equal(m.version,'2.0.0'); assert.equal(m.status,'pending');
 } finally { srv.close(); }
});
