import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process'; import {readFile} from 'node:fs/promises';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
const port=18787, base=`http://127.0.0.1:${port}`;
let proc;
test.before(async()=>{proc=spawn('node',['packages/control-plane/dist/server.js'],{env:{...process.env,PORT:String(port),PUBLIC_BASE_URL:base},stdio:'ignore'});
 for(let i=0;i<50;i++){try{if((await fetch(base+'/healthz')).ok)return}catch{} await new Promise(r=>setTimeout(r,100))} throw new Error('server_not_ready')});
test.after(()=>proc.kill());
async function apiKey(){const ws=await (await fetch(base+'/v1/workspaces',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).json(); const key=await (await fetch(`${base}/v1/workspaces/${ws.id}/api-keys`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).json(); return key.apiKey}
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
test('invalid json is 400',async()=>{const res=await fetch(base+'/v1/workspaces',{method:'POST',body:'{'}); assert.equal(res.status,400)});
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
