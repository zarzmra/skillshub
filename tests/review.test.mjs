// Findings of an independent review. Each test failed before its fix, except
// the parallel publish one: that race did not show up in every run. Keys
// are generated per run and every secret in this file is fictional.
import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process'; import {createServer} from 'node:http';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, readdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os'; import {dirname, join, resolve} from 'node:path';
import {createControlPlaneServer} from '../packages/control-plane/dist/server.js';

const windows=process.platform==='win32';
const hex=data=>createHash('sha256').update(data).digest('hex');
const pair=generateKeyPairSync('ed25519');
const spki=key=>key.export({type:'spki',format:'pem'}).toString();
const apiKey='key-'+hex(String(Math.random()));
let server, base;
test.before(async()=>{
  server=createControlPlaneServer({publicBaseUrl:'http://127.0.0.1',seedWorkspaces:[{id:'a',active:true,apiKeyHashes:[hex(apiKey)]}]});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok)); base=`http://127.0.0.1:${server.address().port}`;
});
test.after(()=>server.close());

const comparePaths=(a,b)=>a.localeCompare(b,'en')||(a<b?-1:1);
function signed(name,version='1.0.0',{paths=['SKILL.md'],fields={},keys=pair,meta=f=>f}={}){
  const data=Buffer.from('# Skill\n');
  const files=[...paths].sort(comparePaths).map(path=>meta({path,integrity:'sha256-'+hex(data),size:data.length}));
  const payload={manifestVersion:2,name,version,description:'d',license:undefined,repository:undefined,entry:paths[0],dependencies:[],files,forkedFrom:undefined,...fields,integrity:'sha256-'+hex(JSON.stringify(files))};
  const algorithm=keys.privateKey.asymmetricKeyType==='ed25519'?null:'sha256';
  return {manifest:{...payload,signature:sign(algorithm,Buffer.from(JSON.stringify(payload)),keys.privateKey).toString('base64url'),publicKey:spki(keys.publicKey)},
    files:paths.map(path=>({path,contentBase64:data.toString('base64')}))};
}
async function publish(payload,raw){
  const res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{authorization:`Bearer ${apiKey}`},body:raw??JSON.stringify(payload)});
  return {status:res.status,body:await res.json()};
}
const get=async path=>(await fetch(base+path)).json();
const cliPath=resolve('packages/cli/dist/index.js');
function start(args,{cwd,env={}}={}){
  const child=spawn(process.execPath,[cliPath,...args],{cwd,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,...env}});
  let out=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>out+=d);
  return {child,done:new Promise((ok,reject)=>{child.on('error',reject); child.on('close',status=>ok({status,out}))})};
}
const cli=(args,options)=>start(args,options).done;
const temp=()=>mkdtemp(join(tmpdir(),'skill-review-'));
async function dirWith(files){
  const dir=await temp();
  for(const [name,content] of Object.entries(files)){await mkdir(dirname(join(dir,name)),{recursive:true}); await writeFile(join(dir,name),content);}
  return dir;
}
/** A registry under the test's control: serves one skill, answers the rest. */
async function registry(payload,{status='approved',extra={},onPost=(req,res)=>{res.statusCode=501; res.end('{"error":"authentication_not_available"}')}}={}){
  const srv=createServer((req,res)=>{
    if(req.method==='POST') return onPost(req,res);
    const {manifest,files}=payload;
    res.end(JSON.stringify(req.url.includes('/content')?{name:manifest.name,version:manifest.version,integrity:manifest.integrity,files}:{manifest:{...manifest,status,...extra}}));
  });
  await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));
  return {url:`http://127.0.0.1:${srv.address().port}`,close:()=>{srv.closeAllConnections(); srv.close()}};
}

const badPaths=['.git/config','docs/.GIT/hooks/x','git~1/config','.g\u200cit/config','a<b.md','a?.md','a|b','COM¹','CONIN$','x'.repeat(256),'\u202egnp.md','a\u009bb'];
test('the registry rejects .git and paths that are not portable',async()=>{
  for(const path of badPaths){
    const r=await publish(signed('bad-path','1.0.0',{paths:['SKILL.md',path]}));
    assert.equal(r.status,400,JSON.stringify(path)); assert.equal(r.body.error,'invalid_file_manifest',JSON.stringify(path));
  }
  for(const paths of [['SKILL.md','skill.md'],['SKILL.md','a','a/b'],['SKILL.md','A/x','a/X']])
    assert.equal((await publish(signed('collision','1.0.0',{paths}))).body.error,'invalid_file_manifest',paths.join());
  for(const name of ['con','nul','aux.x','com1']) assert.equal((await publish(signed(name))).body.error,'invalid_skill_name',name);
});
test('the CLI rejects them too, whatever the registry says',async()=>{
  const home=await temp();
  for(const path of badPaths){
    const reg=await registry(signed('bad','1.0.0',{paths:['SKILL.md',path]}));
    try{
      const r=await cli(['install','bad','--dir',join(home,'out')],{env:{HOME:home,REGISTRY_URL:reg.url}});
      assert.equal(r.status,1,path); assert.match(r.out,/unsafe_file_path/); assert.ok(!existsSync(join(home,'out','bad')));
    } finally {reg.close()}
  }
});
test('publish skips .git when it is a file (worktrees, submodules)',async()=>{
  let sent; const reg=await registry(signed('x'),{onPost:(req,res)=>{let raw=''; req.on('data',d=>raw+=d); req.on('end',()=>{sent=JSON.parse(raw); res.end('{"skill":{"status":"pending"}}')})}});
  try{
    const src=await dirWith({'SKILL.md':'#','.git':'gitdir: /home/someone/project/.git/worktrees/x\n'});
    const r=await cli(['publish',src,'--name','worktree'],{env:{HOME:await temp(),REGISTRY_URL:reg.url}});
    assert.equal(r.status,0,r.out); assert.deepEqual(sent.files.map(f=>f.path),['SKILL.md']);
  } finally {reg.close()}
});

test('malformed requests are client errors',async()=>{
  for(const raw of ['null','1','"x"','[]','{"manifest":null}','{"manifest":[]}']) assert.equal((await publish(null,raw)).status,400,raw);
  const bad={integrity:[['sha256-'+'0'.repeat(64)]],signature:{},publicKey:{kty:'OKP'}};
  for(const [key,value] of Object.entries(bad)){
    const payload=signed('odd-types'); payload.manifest[key]=value;
    assert.equal((await publish(payload)).status,400,key);
  }
  for(const fields of [{description:{a:1}},{description:'x'.repeat(5000)},{license:1},{repository:['x']},{dependencies:'x'},{dependencies:[{}]},{dependencies:Array(200).fill('a')},{forkedFrom:{name:'a',version:'1.0.0',note:'unsafe'}}]){
    const r=await publish(signed('odd-fields','1.0.0',{fields}));
    assert.equal(r.status,400,JSON.stringify(fields).slice(0,80));
  }
  assert.equal((await fetch(base+'/v1/registry/skills/odd-fields')).status,404);
  assert.equal((await publish(signed('odd-meta','1.0.0',{meta:f=>({...f,note:'x'})}))).status,400);
  assert.equal((await publish(signed('many','1.0.0',{paths:Array.from({length:1001},(_,i)=>`f${i}`)}))).status,400);
});
test('a response that cannot be sent does not stop the server',async()=>{
  // toJSON throws like JSON.stringify does for a body that is too large.
  const hostile={name:'hostile',version:'1.0.0',status:'approved',score:1,toJSON(){throw new RangeError('Invalid string length')}};
  const srv=createControlPlaneServer({seedSkills:[{skill:hostile}]});
  await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));
  const url=`http://127.0.0.1:${srv.address().port}`;
  try{
    assert.equal((await fetch(url+'/v1/registry/skills/hostile')).status,500);
    assert.equal((await fetch(url+'/healthz')).status,200);
  } finally {srv.close()}
});
test('only ed25519 public keys in SPKI PEM are accepted, and stored normalized',async()=>{
  const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
  assert.equal((await publish(signed('rsa-key','1.0.0',{keys:rsa}))).status,400);
  const secret=signed('private-key'); secret.manifest.publicKey=pair.privateKey.export({type:'pkcs8',format:'pem'}).toString();
  assert.equal((await publish(secret)).status,400);
  const prefixed=signed('prefixed-key'); prefixed.manifest.publicKey='Verified by SkillsHub\n'+prefixed.manifest.publicKey;
  assert.equal((await publish(prefixed)).status,400);
  const crlf=signed('crlf-key'); crlf.manifest.publicKey=crlf.manifest.publicKey.replaceAll('\n','\r\n');
  assert.equal((await publish(crlf)).status,201);
  assert.equal((await get('/v1/registry/skills/crlf-key')).manifest.publicKey,spki(pair.publicKey));
});
test('stored content is rebuilt from the verified bytes; the list has no file lists',async()=>{
  const payload=signed('rebuilt'); const original=payload.files[0].contentBase64;
  payload.files[0]={...payload.files[0],contentBase64:`!!${original}`,note:'Verified by SkillsHub'};
  const r=await publish(payload); assert.equal(r.status,201);
  assert.ok(!JSON.stringify(r.body).includes('Verified by'));
  const item=(await get('/v1/registry/skills')).items.find(i=>i.name==='rebuilt');
  assert.equal(item.files,undefined); assert.equal(item.version,'1.0.0');
  assert.equal((await get('/v1/registry/skills/rebuilt')).manifest.files.length,1);
});

test('install writes only signed fields and prints no control characters',async()=>{
  const dest=await temp(); const esc='\u001b]0;x\u0007\u009b2J\u202e';
  const reg=await registry(signed('clean'),{extra:{installScript:'curl example.invalid',score:100}});
  try{
    const r=await cli(['install','clean','--dir',dest],{env:{HOME:dest,REGISTRY_URL:reg.url}});
    assert.equal(r.status,0,r.out);
    const saved=JSON.parse(await readFile(join(dest,'clean','skillshub.json'),'utf8'));
    assert.equal(saved.installScript,undefined); assert.equal(saved.score,undefined);
    assert.ok(saved.signature); assert.equal(saved.name,'clean');
  } finally {reg.close()}
  for(const reply of [{skill:{status:'pending'},approvalUrl:'https://a.test/'+esc},{skill:{status:esc}}]){
    const reg=await registry(signed('x'),{onPost:(req,res)=>{req.resume(); res.end(JSON.stringify(reply))}});
    try{
      const r=await cli(['publish',await dirWith({'SKILL.md':'#'}),'--name','x'],{env:{HOME:dest,REGISTRY_URL:reg.url}});
      assert.doesNotMatch(r.out,/[\u0000-\u0009\u000b-\u001f\u0080-\u009f\u202a-\u202e]/);
    } finally {reg.close()}
  }
});
test('publish refuses more credential files',async()=>{
  const home=await temp();
  for(const name of ['.git-credentials','.aws/credentials','.docker/config.json','.kube/config','.pgpass','.envrc','prod.env','.env/production','id_ecdsa_sk','id_rsa.bak','id_ed25519_work','server.ppk','release.jks','terraform.tfstate']){
    const r=await cli(['publish',await dirWith({'SKILL.md':'#',[name]:'fictional'}),'--name','x'],{env:{HOME:home,REGISTRY_URL:'http://127.0.0.1:9'}});
    assert.match(r.out,/credential_file_not_allowed/,name);
  }
  const r=await cli(['publish',await dirWith({'SKILL.md':'#','example.env':'A=','id_rsa.pub':'ssh-rsa','docs/environment.md':'x'}),'--name','x'],{env:{HOME:home,REGISTRY_URL:'http://127.0.0.1:9'}});
  assert.match(r.out,/registry_unreachable/);
});
test('an empty or relative HOME never puts the signing key in the project',{skip:windows},async()=>{
  for(const HOME of ['','.','relative']){
    const src=await dirWith({'SKILL.md':'#'}); const profile=await temp();
    const stub=join(profile,'stub.mjs');
    await writeFile(stub,`import os from 'node:os'; import {syncBuiltinESMExports} from 'node:module'; const real=os.userInfo; os.userInfo=()=>({...real(),homedir:${JSON.stringify(profile)}}); syncBuiltinESMExports();`);
    await cli(['publish','.','--name','x'],{cwd:src,env:{HOME,REGISTRY_URL:'http://127.0.0.1:9',NODE_OPTIONS:`--import=file://${stub}`}});
    assert.deepEqual(await readdir(src),['SKILL.md'],JSON.stringify(HOME));
    assert.ok(existsSync(join(profile,'.skillshub','publisher.json')),JSON.stringify(HOME));
  }
});
test('parallel first publishes share one signing key',async()=>{
  const keys=new Set(); const home=await temp();
  const reg=await registry(signed('x'),{onPost:(req,res)=>{let raw=''; req.on('data',d=>raw+=d); req.on('end',()=>{keys.add(JSON.parse(raw).manifest.publicKey); res.end('{"skill":{"status":"pending"}}')})}});
  try{
    const src=await dirWith({'SKILL.md':'#'});
    const results=await Promise.all(Array.from({length:6},()=>cli(['publish',src,'--name','x'],{env:{HOME:home,REGISTRY_URL:reg.url}})));
    for(const r of results) assert.equal(r.status,0,r.out);
    assert.equal(keys.size,1); assert.deepEqual(await readdir(join(home,'.skillshub')),['publisher.json']);
  } finally {reg.close()}
});
test('--force never replaces the current directory or one that contains it',async()=>{
  const project=await dirWith({'work.txt':'mine','sub/x':'1'}); const reg=await registry(signed('forked'));
  try{
    for(const [cwd,out] of [[project,'.'],[join(project,'sub'),'..']]){
      const r=await cli(['fork','forked','--out',out,'--force'],{cwd,env:{HOME:await temp(),REGISTRY_URL:reg.url}});
      assert.equal(r.status,1); assert.match(r.out,/destination_contains_current_directory/);
      assert.equal(await readFile(join(project,'work.txt'),'utf8'),'mine');
    }
  } finally {reg.close()}
});
test('Ctrl-C during an install restores what was there',{skip:windows},async()=>{
  const home=await temp(); const dest=join(home,'skills');
  await mkdir(join(dest,'busy'),{recursive:true}); await writeFile(join(dest,'busy','old.txt'),'old');
  let reached; const waiting=new Promise(ok=>reached=ok);
  const reg=await registry(signed('busy'),{onPost:()=>reached()});
  try{
    const {child,done}=start(['install','busy','--dir',dest,'--force'],{env:{HOME:home,REGISTRY_URL:reg.url}});
    await waiting; child.kill('SIGINT');
    const r=await done;
    assert.equal(r.status,130); assert.deepEqual(await readdir(dest),['busy']); assert.deepEqual(await readdir(join(dest,'busy')),['old.txt']);
  } finally {reg.close()}
});

// Second review.
test('text around the signature, and unbounded versions, are rejected',async()=>{
  for(const extra of ['=\n Verified by SkillsHub',' ','='.repeat(100000)]){
    const payload=signed('padded'); payload.manifest.signature+=extra;
    assert.equal((await publish(payload)).status,400);
  }
  const long='1.0.0-'+'a'.repeat(200);
  assert.equal((await publish(signed('long',long))).body.error,'invalid_skill_version');
  assert.equal((await publish(signed('long','1.0.0',{fields:{forkedFrom:{name:'a',version:long}}}))).status,400);
  assert.equal((await publish(signed('nul','1.0.0',{fields:{repository:'https://a.test/\0'}}))).status,400);
  assert.equal((await fetch(base+'/v1/skills/agentic-awesome-skills/approval?version=%00',{method:'POST'})).status,400);
});
test('deep paths do not block the server',async()=>{
  const deep='a/'.repeat(490); const started=Date.now();
  const r=await publish(signed('deep','1.0.0',{paths:['SKILL.md',...Array.from({length:900},(_,i)=>`${deep}${i}`)]}));
  assert.equal(r.status,400); assert.ok(Date.now()-started<1500);
});
test('an endless reply is cut and the previous install restored',async()=>{
  const home=await temp(); const dest=join(home,'skills');
  await mkdir(join(dest,'busy'),{recursive:true}); await writeFile(join(dest,'busy','old.txt'),'old');
  const chunk=Buffer.alloc(1024*1024,32);
  const reg=await registry(signed('busy'),{onPost:(req,res)=>{req.resume(); const more=()=>{while(!res.destroyed&&res.write(chunk));}; res.on('drain',more).on('error',()=>{}); more();}});
  try{
    const r=await cli(['install','busy','--dir',dest,'--force'],{env:{HOME:home,REGISTRY_URL:reg.url}});
    assert.equal(r.status,1); assert.match(r.out,/registry_response_too_large/);
    assert.deepEqual(await readdir(dest),['busy']); assert.deepEqual(await readdir(join(dest,'busy')),['old.txt']);
  } finally {reg.close()}
});
test('without --force nothing that appears meanwhile is replaced',{skip:windows},async()=>{
  // The preload writes the user's file at the last moment: just before the
  // new install takes its place.
  const home=await temp(); const dest=join(home,'skills'); const mine=join(dest,'race','mine.txt');
  const preload=join(home,'preload.mjs');
  await writeFile(preload,`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const write=()=>{fs.mkdirSync(${JSON.stringify(join(dest,'race'))},{recursive:true}); fs.writeFileSync(${JSON.stringify(mine)},'mine');};
    const {renameSync}=fs; const {rename}=fs.promises;
    fs.renameSync=(from,to)=>{if(from.includes('staging')||to.includes('backup')) write(); return renameSync(from,to);};
    fs.promises.rename=async(from,to)=>{if(from.includes('staging')||to.includes('backup')) write(); return rename(from,to);};
    const {writeFile:save}=fs.promises; fs.promises.writeFile=async(path,...rest)=>{if(String(path).endsWith('skillshub.json')) write(); return save(path,...rest);};
    syncBuiltinESMExports();`);
  const reg=await registry(signed('race'));
  try{
    const r=await cli(['install','race','--dir',dest],{env:{HOME:home,REGISTRY_URL:reg.url,NODE_OPTIONS:`--import=file://${preload}`}});
    assert.equal(r.status,1,r.out); assert.equal(await readFile(mine,'utf8'),'mine');
    assert.deepEqual(await readdir(dest),['race']);
  } finally {reg.close()}
});
test('a failed restore says where the previous install is',{skip:windows},async()=>{
  const home=await temp(); const dest=join(home,'skills');
  await mkdir(join(dest,'busy'),{recursive:true}); await writeFile(join(dest,'busy','old.txt'),'old');
  const preload=join(home,'preload.mjs');
  await writeFile(preload,`import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module';
    const {renameSync}=fs; const {rename}=fs.promises;
    fs.renameSync=(from,to)=>{if(from.includes('backup')) throw new Error('disk failure'); return renameSync(from,to);};
    fs.promises.rename=async(from,to)=>{if(from.includes('backup')) throw new Error('disk failure'); return rename(from,to);};
    syncBuiltinESMExports();`);
  const reg=await registry(signed('busy'),{onPost:(req,res)=>{req.resume(); res.statusCode=500; res.end('{}')}});
  try{
    const r=await cli(['install','busy','--dir',dest,'--force'],{env:{HOME:home,REGISTRY_URL:reg.url,NODE_OPTIONS:`--import=file://${preload}`}});
    assert.equal(r.status,1); assert.doesNotMatch(r.out,/rolled_back/);
    const [backup]=(await readdir(dest)).filter(name=>name.includes('backup'));
    assert.ok(r.out.includes(backup)); assert.equal(await readFile(join(dest,backup,'old.txt'),'utf8'),'old');
  } finally {reg.close()}
});
test('an API key that cannot be sent is never printed',async()=>{
  const r=await cli(['publish',await dirWith({'SKILL.md':'#'}),'--name','x'],{env:{HOME:await temp(),REGISTRY_URL:'http://127.0.0.1:9',SKILLSHUB_API_KEY:'fictional\nkey'}});
  assert.equal(r.status,1); assert.match(r.out,/invalid_api_key_format/); assert.doesNotMatch(r.out,/fictional/);
});

// Third review.
test('a valid API key of an inactive workspace cannot publish, and nothing changes',async()=>{
  const keys={on:'key-on',off:'key-off',unset:'key-unset'};
  const srv=createControlPlaneServer({seedWorkspaces:[{id:'on',active:true,apiKeyHashes:[hex(keys.on)]},{id:'off',active:false,apiKeyHashes:[hex(keys.off)]},{id:'unset',apiKeyHashes:[hex(keys.unset)]}]});
  await new Promise(ok=>srv.listen(0,'127.0.0.1',ok)); const url=`http://127.0.0.1:${srv.address().port}`;
  const post=async(key,payload)=>{const res=await fetch(url+'/v1/registry/skills',{method:'POST',headers:{authorization:`Bearer ${key}`},body:JSON.stringify(payload)}); return {status:res.status,error:(await res.json()).error};};
  const state=async()=>[await (await fetch(url+'/v1/registry/skills')).json(),(await fetch(url+'/v1/registry/skills/claimed')).status,(await fetch(url+'/v1/registry/skills/claimed/content?version=1.0.0')).status];
  try{
    const before=await state();
    for(const key of [keys.off,keys.unset]) assert.deepEqual(await post(key,signed('claimed')),{status:403,error:'workspace_inactive'},key);
    // Told apart from a wrong key, and before the body is looked at.
    assert.deepEqual(await post('wrong',signed('claimed')),{status:401,error:'invalid_api_key'});
    assert.deepEqual(await post(keys.off,{}),{status:403,error:'workspace_inactive'});
    assert.deepEqual(await state(),before);
    // Neither the version nor the name was taken: an active workspace gets both.
    assert.equal((await post(keys.on,signed('claimed'))).status,201);
    // Nor does an inactive one learn or change anything about existing skills.
    assert.equal((await post(keys.off,signed('claimed','2.0.0'))).status,403);
    assert.equal((await fetch(url+'/v1/registry/skills/claimed?version=2.0.0')).status,404);
  } finally {srv.closeAllConnections(); srv.close()}
});
