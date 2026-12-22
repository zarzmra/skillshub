import test from 'node:test'; import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto'; import {setTimeout as sleep} from 'node:timers/promises';
import {skillRepositoryContract, workspaceRepositoryContract} from './contracts/repositories.mjs';
import {InMemorySkillRepository, InMemoryWorkspaceRepository} from '../packages/control-plane/dist/repositories/memory.js';
import {createControlPlaneServer} from '../packages/control-plane/dist/server.js';

skillRepositoryContract('memory',initial=>new InMemorySkillRepository(initial));
workspaceRepositoryContract('memory',initial=>new InMemoryWorkspaceRepository(initial));

const hex=data=>createHash('sha256').update(data).digest('hex');
/** The same repository behind the delays of a network, as a database would be. */
function remote(repository){
  return new Proxy(repository,{get:(target,name)=>async(...args)=>{await sleep(5); const result=await target[name](...args); await sleep(5); return result;}});
}
function manifest(name,version){
  const pair=generateKeyPairSync('ed25519');
  const payload={name,version,entry:'README.md',integrity:'sha256-'+hex(name),dependencies:[]};
  return {manifest:{...payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),pair.privateKey).toString('base64url'),publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString()}};
}
async function serve(options,run){
  const server=createControlPlaneServer(options); await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const url=`http://127.0.0.1:${server.address().port}`;
  const publish=(key,payload)=>fetch(url+'/v1/registry/skills',{method:'POST',headers:{authorization:`Bearer ${key}`},body:JSON.stringify(payload)});
  try{await run(url,publish)} finally {server.closeAllConnections(); server.close()}
}
const workspaces=()=>new InMemoryWorkspaceRepository([{id:'a',name:'a',active:true,apiKeyHashes:[hex('key-a')]},{id:'b',name:'b',active:true,apiKeyHashes:[hex('key-b')]}]);

test('the control plane works with a repository that takes its time',async()=>{
  await serve({skills:remote(new InMemorySkillRepository()),workspaces:remote(workspaces())},async(url,publish)=>{
    let replies=await Promise.all([1,2,3].map(()=>publish('key-a',manifest('same','1.0.0'))));
    assert.deepEqual(replies.map(r=>r.status).sort(),[201,409,409]);
    replies=await Promise.all(['a','b'].map(id=>publish(`key-${id}`,manifest('contested',id==='a'?'1.0.0':'2.0.0'))));
    assert.deepEqual(replies.map(r=>r.status).sort(),[201,404]);
    assert.equal((await publish('key-c',manifest('x','1.0.0'))).status,401);
    assert.deepEqual((await (await fetch(url+'/v1/registry/skills')).json()).items.map(i=>i.name).sort(),['contested','same']);
    assert.equal((await fetch(url+'/w/a/badge')).status,200); assert.equal((await fetch(url+'/w/zz/badge')).status,404);
    assert.equal((await fetch(url+'/v1/skills/same/approval',{method:'POST'})).status,501);
  });
});
test('deactivating a workspace stops its API keys and keeps what it published',async()=>{
  const active={a:true,b:true}, skills=new InMemorySkillRepository(), stored=workspaces(); let writes=0;
  const counted=new Proxy(skills,{get:(target,name)=>(...args)=>{if(name==='publish') writes++; return target[name](...args);}});
  const changing={find:id=>stored.find(id),findByApiKeyHash:async hash=>{const ws=await stored.findByApiKeyHash(hash); return ws&&{...ws,active:active[ws.id]};}};
  await serve({skills:counted,workspaces:remote(changing)},async(url,publish)=>{
    const answer=async(key,name,version)=>{const reply=await publish(key,manifest(name,version)); return [reply.status,(await reply.json()).error];};
    assert.deepEqual(await answer('key-a','owned','1.0.0'),[201,undefined]);
    const published=await skills.find('owned','1.0.0'), list=await skills.listLatest(); writes=0;
    active.a=false;
    for(const [name,version] of [['owned','1.1.0'],['owned','1.0.0'],['fresh','1.0.0']]) assert.deepEqual(await answer('key-a',name,version),[403,'workspace_inactive']);
    assert.equal(writes,0); assert.deepEqual(await skills.listLatest(),list); assert.deepEqual(await skills.find('owned','1.0.0'),published);
    for(const [name,version] of [['owned','1.1.0'],['fresh','1.0.0']]){assert.equal(await skills.find(name,version),undefined); assert.equal(await skills.content(name,version),undefined);}
    // Its names are not released, and the other workspace keeps working.
    assert.deepEqual(await answer('key-b','owned','1.1.0'),[404,'skill_not_found']);
    assert.deepEqual(await answer('key-b','fresh','1.0.0'),[201,undefined]);
    active.a=true;
    assert.deepEqual(await answer('key-a','owned','1.1.0'),[201,undefined]);
    assert.deepEqual(await answer('key-a','fresh','1.1.0'),[404,'skill_not_found']);
  });
});
test('a failing repository is an internal error without details, never a success',async()=>{
  const failing=new Proxy({},{get:()=>async()=>{throw new Error('connection to db.internal failed')}});
  await serve({skills:failing,workspaces:workspaces()},async(url,publish)=>{
    for(const reply of [await publish('key-a',manifest('x','1.0.0')),await fetch(url+'/v1/registry/skills'),await fetch(url+'/v1/registry/skills/x')]){
      assert.equal(reply.status,500); assert.deepEqual(await reply.json(),{error:'internal_error'});
    }
  });
  await serve({workspaces:failing},async(url,publish)=>{
    assert.equal((await publish('key-a',manifest('x','1.0.0'))).status,500);
    assert.equal((await fetch(url+'/healthz')).status,200);
  });
});
