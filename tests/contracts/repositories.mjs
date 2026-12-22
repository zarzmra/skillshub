// Contract of SkillRepository and WorkspaceRepository
// (packages/control-plane/src/repositories/types.ts). Every implementation
// must pass it; tests/repositories.test.mjs runs it against memory. Not covered,
// because the interface cannot provoke it: a failure halfway through publish()
// must leave nothing behind. A database implementation needs its own test.
import test from 'node:test'; import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign, verify} from 'node:crypto';

const pair=generateKeyPairSync('ed25519');
const hex=data=>createHash('sha256').update(data).digest('hex');
export function skill(name,version,fields={}){
  return {manifestVersion:2,name,version,description:`${name} ${version}`,status:'pending',score:50,changelog:['published'],
    integrity:'sha256-'+hex(name+version),signature:'c2lnbmF0dXJl',publicKey:'fictional public key',...fields};
}
const file=(path,data)=>({path,contentBase64:Buffer.from(data).toString('base64')});
const versionOf=async promise=>(await promise)?.version;

/** `create(initial)` returns a new repository with `[{skill, content?}]` and workspaces 'a' and 'b' available. */
export function skillRepositoryContract(implementation,create){
  const contract=(name,run)=>test(`${implementation} · skills: ${name}`,async()=>run(await create([])));

  contract('unknown skills are undefined and the list is empty',async repo=>{
    assert.equal(await repo.find('nobody'),undefined); assert.equal(await repo.find('nobody','1.0.0'),undefined);
    assert.equal(await repo.content('nobody','1.0.0'),undefined); assert.deepEqual([...await repo.listLatest()],[]);
  });
  contract('a signed manifest comes back with the same bytes and still verifies',async repo=>{
    // Nested key order, non-ASCII text and numbers as strings are what a
    // JSON column would change.
    const payload={manifestVersion:2,name:'signed',version:'1.0.0',description:'Descripción · ñ "\u2028" 1.10',entry:'SKILL.md',dependencies:['b','a'],
      files:[{path:'SKILL.md',integrity:'sha256-'+hex('x'),size:1}],forkedFrom:{version:'1.0.0',name:'origin'}};
    const text=JSON.stringify(payload); const signature=sign(null,Buffer.from(text),pair.privateKey).toString('base64url');
    await repo.publish({workspaceId:'a',skill:{...payload,signature,publicKey:'pem',status:'pending',score:50}});
    const {signature:stored,publicKey,status,score,changelog,...rest}=await repo.find('signed','1.0.0');
    assert.equal(JSON.stringify(rest),text); assert.equal(publicKey,'pem'); assert.equal(status,'pending'); assert.equal(score,50);
    assert.ok(verify(null,Buffer.from(JSON.stringify(rest)),pair.publicKey,Buffer.from(stored,'base64url')));
  });
  contract('content is kept per version, also for skills that are not approved',async repo=>{
    await repo.publish({workspaceId:'a',skill:skill('files','1.0.0'),content:[file('SKILL.md','uno'),file('a/ñ.md','')]});
    await repo.publish({workspaceId:'a',skill:skill('files','2.0.0'),content:[file('SKILL.md','dos')]});
    await repo.publish({workspaceId:'a',skill:skill('files','3.0.0')});
    assert.deepEqual([...await repo.content('files','1.0.0')],[file('SKILL.md','uno'),file('a/ñ.md','')]);
    assert.deepEqual([...await repo.content('files','2.0.0')],[file('SKILL.md','dos')]);
    assert.equal(await repo.content('files','3.0.0'),undefined);
  });
  contract('content keeps its order and every byte',async repo=>{
    const content=[file('z.bin',Buffer.from([0,255,254,128,10,13,0])),file('a.md','a'),file('M/x','\0')];
    await repo.publish({workspaceId:'a',skill:skill('binary','1.0.0'),content});
    assert.deepEqual([...await repo.content('binary','1.0.0')],content);
  });
  contract('a published version never changes',async repo=>{
    assert.equal(await repo.publish({workspaceId:'a',skill:skill('fixed','1.0.0'),content:[file('SKILL.md','first')]}),'created');
    assert.equal(await repo.publish({workspaceId:'a',skill:skill('fixed','1.0.0',{description:'other',status:'approved'}),content:[file('SKILL.md','second')]}),'version_exists');
    assert.deepEqual({...await repo.find('fixed','1.0.0')},skill('fixed','1.0.0'));
    assert.deepEqual([...await repo.content('fixed','1.0.0')],[file('SKILL.md','first')]);
  });
  contract('a name belongs to the workspace that published it first, in both directions',async repo=>{
    await repo.publish({workspaceId:'a',skill:skill('of-a','1.0.0')}); await repo.publish({workspaceId:'b',skill:skill('of-b','1.0.0')});
    for(const [workspaceId,name] of [['b','of-a'],['a','of-b']]) for(const version of ['1.0.0','2.0.0'])
      assert.equal(await repo.publish({workspaceId,skill:skill(name,version,{description:'intruder'}),content:[file('SKILL.md','x')]}),'name_taken');
    assert.equal(await repo.find('of-a','2.0.0'),undefined); assert.equal(await repo.content('of-a','1.0.0'),undefined);
    assert.equal((await repo.find('of-a')).description,'of-a 1.0.0');
    assert.equal(await repo.publish({workspaceId:'a',skill:skill('of-a','2.0.0')}),'created');
  });
  contract('latest is the last published version, not the highest number',async repo=>{
    for(const version of ['2.0.0','10.0.0','1.5.0']) await repo.publish({workspaceId:'a',skill:skill('order',version)});
    assert.equal(await versionOf(repo.find('order')),'1.5.0'); assert.equal(await versionOf(repo.find('order','latest')),'1.5.0');
    assert.equal(await versionOf(repo.find('order','10.0.0')),'10.0.0'); assert.equal(await repo.find('order','3.0.0'),undefined);
  });
  test(`${implementation} · skills: a pending or rejected release never hides the last approved one`,async()=>{
    const repo=await create([{skill:skill('mixed','1.0.0',{status:'approved'})},{skill:skill('mixed','1.1.0',{status:'approved'})},{skill:skill('mixed','1.2.0',{status:'rejected'})}]);
    await repo.publish({workspaceId:'a',skill:skill('mixed','2.0.0')}); await repo.publish({workspaceId:'b',skill:skill('single','1.0.0')});
    assert.equal(await versionOf(repo.find('mixed')),'1.1.0'); assert.equal(await versionOf(repo.find('mixed','2.0.0')),'2.0.0');
    const list=await repo.listLatest();
    assert.deepEqual(list.map(s=>`${s.name}@${s.version}`).sort(),['mixed@1.1.0','single@1.0.0']);
    for(const item of list) assert.deepEqual({...item},{...await repo.find(item.name)});
  });
  test(`${implementation} · skills: the last approved version is by publication order, and each version has its own score`,async()=>{
    const repo=await create([{skill:skill('back','1.10.0',{status:'approved',score:90})},{skill:skill('back','1.9.1',{status:'approved',score:70})},{skill:skill('refused','1.0.0',{status:'rejected',score:10})}]);
    assert.equal(await versionOf(repo.find('back')),'1.9.1');
    assert.deepEqual([(await repo.find('back')).score,(await repo.find('back','1.10.0')).score],[70,90]);
    // Rejected only: still known, the caller sees why it cannot be installed.
    assert.equal((await repo.find('refused')).status,'rejected');
    assert.deepEqual((await repo.listLatest()).map(s=>`${s.name}@${s.version}:${s.score}`).sort(),['back@1.9.1:70','refused@1.0.0:10']);
  });
  test(`${implementation} · skills: two workspaces racing for an initial name without owner cannot both get it`,async()=>{
    const repo=await create([{skill:skill('open','1.0.0',{status:'approved'})}]);
    const results=await Promise.all(['a','b'].map((workspaceId,n)=>repo.publish({workspaceId,skill:skill('open',`${n+2}.0.0`)})));
    assert.deepEqual([...results].sort(),['created','name_taken']);
  });
  test(`${implementation} · skills: an initial skill has no owner until somebody publishes its name`,async()=>{
    const repo=await create([{skill:skill('seed','1.0.0',{status:'approved'}),content:[file('SKILL.md','seed')]}]);
    assert.deepEqual([...await repo.content('seed','1.0.0')],[file('SKILL.md','seed')]);
    assert.equal(await repo.publish({workspaceId:'b',skill:skill('seed','1.0.0')}),'version_exists');
    assert.equal(await repo.publish({workspaceId:'a',skill:skill('seed','2.0.0')}),'created');
    assert.equal(await repo.publish({workspaceId:'b',skill:skill('seed','3.0.0')}),'name_taken');
  });
  contract('of several simultaneous publications of one version, one wins',async repo=>{
    const results=await Promise.all(Array.from({length:8},(_,i)=>repo.publish({workspaceId:'a',skill:skill('race','1.0.0',{description:`try ${i}`}),content:[file('SKILL.md',`try ${i}`)]})));
    assert.deepEqual([...results].sort(),['created',...Array(7).fill('version_exists')]);
    const winner=`try ${results.indexOf('created')}`;
    assert.equal((await repo.find('race')).description,winner); assert.deepEqual([...await repo.content('race','1.0.0')],[file('SKILL.md',winner)]);
  });
  contract('two workspaces racing for a new name cannot both get it',async repo=>{
    for(let i=0;i<5;i++){
      const name=`new-${i}`; const order=i%2?['a','b']:['b','a'];
      const results=await Promise.all(order.map((workspaceId,n)=>repo.publish({workspaceId,skill:skill(name,`${n+1}.0.0`)})));
      assert.deepEqual([...results].sort(),['created','name_taken']);
      const loser=order[results.indexOf('name_taken')];
      assert.equal(await repo.publish({workspaceId:loser,skill:skill(name,'9.0.0')}),'name_taken');
    }
  });
  contract('objects passed in or returned are not the stored ones',async repo=>{
    const input=skill('isolated','1.0.0',{dependencies:['x']}); const content=[file('SKILL.md','kept')];
    await repo.publish({workspaceId:'a',skill:input,content});
    const expected=structuredClone(input);
    input.status='approved'; input.dependencies.push('y'); content[0].contentBase64=''; content.push(file('new',''));
    const returned=await repo.find('isolated'); const files=await repo.content('isolated','1.0.0');
    Reflect.set(returned,'status','approved'); Reflect.set(returned.dependencies,0,'z'); Reflect.set(files[0],'contentBase64','');
    assert.deepEqual({...await repo.find('isolated')},expected);
    assert.deepEqual([...await repo.content('isolated','1.0.0')],[file('SKILL.md','kept')]);
  });
}

/** `create(initial)` returns a new repository with `[{id, name, active, apiKeyHashes}]`. */
export function workspaceRepositoryContract(implementation,create){
  const [first,second,third,unknown]=['1','2','3','4'].map(hex);
  const contract=(name,run)=>test(`${implementation} · workspaces: ${name}`,async()=>run(await create([
    {id:'a',name:'Workspace a',active:true,apiKeyHashes:[first,second]},{id:'b',name:'Ñandú',active:false,apiKeyHashes:[third]},{id:'c',name:'c',active:true,apiKeyHashes:[]}])));

  contract('are found by id, without their API key hashes',async repo=>{
    assert.deepEqual({...await repo.find('a')},{id:'a',name:'Workspace a',active:true});
    assert.deepEqual({...await repo.find('b')},{id:'b',name:'Ñandú',active:false});
    for(const id of ['A','','d','__proto__']) assert.equal(await repo.find(id),undefined,id);
  });
  contract('are found by any of their keys and by no other',async repo=>{
    // `active` must survive this lookup: the server authorizes with it.
    for(const [hash,id,active] of [[first,'a',true],[second,'a',true],[third,'b',false]]){
      const found=await repo.findByApiKeyHash(hash); assert.equal(found.id,id); assert.equal(found.active,active);
    }
    for(const hash of [unknown,'',first.slice(0,-1),first.slice(0,32),first+'00','not hex','1']) assert.equal(await repo.findByApiKeyHash(hash),undefined,hash);
    assert.ok(!JSON.stringify(await repo.findByApiKeyHash(first)).includes(first));
  });
  contract('cannot be changed through a returned object',async repo=>{
    Reflect.set(await repo.find('b'),'active',true);
    assert.equal((await repo.find('b')).active,false);
  });
}
