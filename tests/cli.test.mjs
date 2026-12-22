import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {generateKeyPairSync, sign, createHash, randomBytes} from 'node:crypto';
import {createControlPlaneServer} from '../packages/control-plane/dist/server.js';
import {mkdtemp, mkdir, writeFile, readFile, stat, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os'; import {join} from 'node:path';

const port=18788, base=`http://127.0.0.1:${port}`;
let server, home, apiKey;
function cli(args, registry=base, key=apiKey){
  return new Promise((resolve,reject)=>{
    const child=spawn('node',['packages/cli/dist/index.js',...args],{env:{...process.env,REGISTRY_URL:registry,HOME:home,SKILLSHUB_API_KEY:key||''}});
    let out=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>out+=d);
    child.on('error',reject); child.on('close',status=>resolve({status,out}));
  });
}
test.before(async()=>{
  home=await mkdtemp(join(tmpdir(),'skillshub-home-'));
  // Keys cannot be minted over HTTP; seed one workspace through code with a
  // per-run generated key (hash only). The production entrypoint seeds none.
  apiKey='test-'+randomBytes(24).toString('base64url');
  server=createControlPlaneServer({publicBaseUrl:base,seedWorkspaces:[{id:'test-workspace',active:true,apiKeyHashes:[createHash('sha256').update(apiKey).digest('hex')]}]});
  await new Promise(ok=>server.listen(port,'127.0.0.1',ok));
});
test.after(()=>server.close());

test('publish pending; anonymous approval cannot approve or reject', async()=>{
  const src=await mkdtemp(join(tmpdir(),'skill-src-'));
  await mkdir(join(src,'scripts'));
  await writeFile(join(src,'SKILL.md'),'# Demo\nDo the thing.\n');
  await writeFile(join(src,'scripts','run.txt'),'real content\n');
  let r=await cli(['publish',src,'--name','demo-skill','--version','1.0.0']);
  assert.equal(r.status,0,r.out);
  assert.match(r.out,/status: pending \(not approved yet\)/);
  assert.doesNotMatch(r.out,/^Published/m);
  assert.equal((await stat(join(home,'.skillshub','publisher.json'))).mode & 0o777, 0o600);
  // Forged owner/reviewer identities in the body prove nothing.
  for(const decision of ['approved','rejected']){
    const res=await fetch(base+'/v1/skills/demo-skill/approval',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ownerId:'a',reviewerId:'b',decision})});
    assert.equal(res.status,501);
    const body=await res.json();
    assert.equal(body.error,'authentication_not_available'); assert.equal(body.status,'pending');
  }
  const manifest=(await (await fetch(base+'/v1/registry/skills/demo-skill')).json()).manifest;
  assert.equal(manifest.status,'pending'); assert.equal(manifest.ownerId,undefined);
  const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
  r=await cli(['install','demo-skill','--dir',dest]);
  assert.equal(r.status,1); assert.match(r.out,/skill_not_approved/);
});

test('two versions of same name are preserved immutably', async()=>{
  const mk=async(content)=>{const src=await mkdtemp(join(tmpdir(),'skill-src-'));await writeFile(join(src,'SKILL.md'),content);return src};
  let r=await cli(['publish',await mk('# v1\n'),'--name','versioned-skill','--version','1.0.0']);
  assert.equal(r.status,0,r.out);
  r=await cli(['publish',await mk('# v2 longer\n'),'--name','versioned-skill','--version','2.0.0']);
  assert.equal(r.status,0,r.out);
  const v1=(await (await fetch(base+'/v1/registry/skills/versioned-skill?version=1.0.0')).json()).manifest;
  const v2=(await (await fetch(base+'/v1/registry/skills/versioned-skill?version=2.0.0')).json()).manifest;
  assert.equal(v1.version,'1.0.0'); assert.equal(v2.version,'2.0.0');
  assert.notEqual(v1.integrity,v2.integrity);
  assert.equal(v1.files[0].size,5); assert.equal(v2.files[0].size,12);
  // content endpoint resolves the exact version requested
  for(const [v,m] of [['1.0.0',v1],['2.0.0',v2]]){
    const res=await fetch(`${base}/v1/registry/skills/versioned-skill/content?version=${v}`);
    assert.equal(res.status,409); const body=await res.json();
    assert.equal(body.version,v); assert.equal(body.integrity,m.integrity);
  }
  // neither version can be overwritten
  r=await cli(['publish',await mk('# v1 again\n'),'--name','versioned-skill','--version','1.0.0']);
  assert.equal(r.status,1); assert.match(r.out,/version_immutable/);
  const v1After=(await (await fetch(base+'/v1/registry/skills/versioned-skill?version=1.0.0')).json()).manifest;
  assert.equal(v1After.integrity,v1.integrity);
});

test('publish requires a valid SKILLSHUB_API_KEY and never prints it', async()=>{
  const src=await mkdtemp(join(tmpdir(),'skill-src-'));
  await writeFile(join(src,'SKILL.md'),'# Auth\n');
  let r=await cli(['publish',src,'--name','auth-skill','--version','1.0.0'],base,null);
  assert.equal(r.status,1); assert.match(r.out,/invalid_api_key/);
  r=await cli(['publish',src,'--name','auth-skill','--version','1.0.0'],base,'invalid-token');
  assert.equal(r.status,1); assert.match(r.out,/invalid_api_key/); assert.doesNotMatch(r.out,/invalid-token/);
  r=await cli(['publish',src,'--name','auth-skill','--version','1.0.0']);
  assert.equal(r.status,0,r.out); assert.match(r.out,/status: pending/); assert.doesNotMatch(r.out,new RegExp(apiKey));
  const manifest=(await (await fetch(base+'/v1/registry/skills/auth-skill')).json()).manifest;
  assert.doesNotMatch(JSON.stringify(manifest),new RegExp(apiKey));
});

test('approved bundle installs completely and fork copies files', async()=>{
  const files=[{path:'SKILL.md',data:'# Demo\nDo the thing.\n'},{path:'scripts/run.txt',data:'real content\n'}];
  const meta=files.map(f=>({path:f.path,integrity:'sha256-'+createHash('sha256').update(f.data).digest('hex'),size:Buffer.byteLength(f.data)}));
  const {server,url}=await fakeRegistry(signedManifest(meta,'demo-skill'),files.map(f=>({path:f.path,contentBase64:Buffer.from(f.data).toString('base64')})));
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    let r=await cli(['install','demo-skill@1.0.0','--dir',dest],url);
    assert.equal(r.status,0,r.out); assert.match(r.out,/Installed demo-skill@1\.0\.0 \(2 files, integrity verified\)/);
    assert.equal(await readFile(join(dest,'demo-skill','SKILL.md'),'utf8'),'# Demo\nDo the thing.\n');
    assert.equal(await readFile(join(dest,'demo-skill','scripts','run.txt'),'utf8'),'real content\n');
    const manifest=JSON.parse(await readFile(join(dest,'demo-skill','skillshub.json'),'utf8'));
    assert.equal(manifest.manifestVersion,2); assert.equal(manifest.files.length,2); assert.ok(manifest.signature);
    r=await cli(['install','demo-skill','--dir',dest],url);
    assert.equal(r.status,1); assert.match(r.out,/destination_not_empty/);
    r=await cli(['install','demo-skill','--dir',dest,'--force'],url);
    assert.equal(r.status,0,r.out);
    assert.deepEqual((await readdir(dest)).filter(n=>n.startsWith('.skillshub-')),[]);
    const forkDir=join(await mkdtemp(join(tmpdir(),'skill-fork-')),'out');
    r=await cli(['fork','demo-skill','--out',forkDir],url);
    assert.equal(r.status,0,r.out);
    assert.equal(await readFile(join(forkDir,'scripts','run.txt'),'utf8'),'real content\n');
    const forkManifest=JSON.parse(await readFile(join(forkDir,'skillshub.json'),'utf8'));
    assert.equal(forkManifest.name,'demo-skill-fork');
    assert.equal(forkManifest.forkedFrom.name,'demo-skill');
    assert.equal(forkManifest.signature,undefined);
    assert.equal(forkManifest.publicKey,undefined);
    assert.equal(forkManifest.integrity,manifest.integrity);
  } finally { server.close(); }
});

test('install --force activation failure restores previous files intact', async()=>{
  const meta=[{path:'SKILL.md',integrity:'sha256-'+createHash('sha256').update('new').digest('hex'),size:3}];
  const {server,url}=await fakeRegistry(signedManifest(meta,'demo-skill'),[{path:'SKILL.md',contentBase64:Buffer.from('new').toString('base64')}],{activationFails:true});
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    await mkdir(join(dest,'demo-skill'));
    await writeFile(join(dest,'demo-skill','SKILL.md'),'previous version');
    await writeFile(join(dest,'demo-skill','keep.txt'),'keep me');
    const r=await cli(['install','demo-skill','--dir',dest,'--force'],url);
    assert.equal(r.status,1); assert.match(r.out,/activation_failed_install_rolled_back/);
    assert.equal(await readFile(join(dest,'demo-skill','SKILL.md'),'utf8'),'previous version');
    assert.equal(await readFile(join(dest,'demo-skill','keep.txt'),'utf8'),'keep me');
    assert.deepEqual((await readdir(dest)).filter(n=>n.startsWith('.skillshub-')),[]);
  } finally { server.close(); }
});

test('seed/legacy skill without signed bundle is rejected, not fake-installed', async()=>{
  const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
  const r=await cli(['install','agentic-awesome-skills','--dir',dest]);
  assert.equal(r.status,1); assert.match(r.out,/unverifiable_skill_content/);
});

function fakeRegistry(manifest, files, options={}){
  const requests=[];
  return new Promise(resolve=>{
    const server=createServer((req,res)=>{ requests.push(req.url);
      if(req.url.startsWith('/v1/activation') && options.activationFails){res.writeHead(500,{'content-type':'application/json'});return res.end(JSON.stringify({error:'activation_down'}));}
      if((req.url==='/v1/activation' || req.url==='/v1/forks') && options.registration501){res.writeHead(501,{'content-type':'application/json'});return res.end(JSON.stringify({error:'authentication_not_available'}));}
      res.writeHead(200,{'content-type':'application/json'});
      if(req.url.includes('/content')) return res.end(JSON.stringify({name:manifest.name,version:options.contentVersion||manifest.version,integrity:manifest.integrity,files}));
      if(req.url==='/v1/activation') return res.end(JSON.stringify({active:true}));
      if(req.url==='/v1/forks') return res.end(JSON.stringify({forked:true}));
      return res.end(JSON.stringify({manifest}));
    });
    server.listen(0,'127.0.0.1',()=>resolve({server,requests,url:`http://127.0.0.1:${server.address().port}`}));
  });
}
function signedManifest(fileMeta,name='evil-skill',version='1.0.0'){
  const pair=generateKeyPairSync('ed25519');
  const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
  const integrity='sha256-'+createHash('sha256').update(JSON.stringify([...fileMeta].sort((a,b)=>a.path.localeCompare(b.path)))).digest('hex');
  const unsigned={manifestVersion:2,name,version,description:undefined,license:undefined,repository:undefined,entry:fileMeta[0].path,dependencies:[],files:[...fileMeta].sort((a,b)=>a.path.localeCompare(b.path)),forkedFrom:undefined,integrity};
  return {...unsigned,signature:sign(null,Buffer.from(JSON.stringify(unsigned)),pair.privateKey).toString('base64url'),publicKey:pub,status:'approved'};
}

test('invalid file integrity is rejected', async()=>{
  const meta=[{path:'SKILL.md',integrity:'sha256-'+createHash('sha256').update('good').digest('hex'),size:4}];
  const {server,url}=await fakeRegistry(signedManifest(meta),[{path:'SKILL.md',contentBase64:Buffer.from('evil').toString('base64')}]);
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    const r=await cli(['install','evil-skill','--dir',dest],url);
    assert.equal(r.status,1); assert.match(r.out,/file_integrity_mismatch/);
  } finally { server.close(); }
});

test('path traversal in signed file list is rejected', async()=>{
  const meta=[{path:'../escape.md',integrity:'sha256-'+createHash('sha256').update('x').digest('hex'),size:1}];
  const {server,url}=await fakeRegistry(signedManifest(meta),[{path:'../escape.md',contentBase64:Buffer.from('x').toString('base64')}]);
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    const r=await cli(['install','evil-skill','--dir',dest],url);
    assert.equal(r.status,1); assert.match(r.out,/unsafe_file_path/);
  } finally { server.close(); }
});

test('network error and invalid JSON are honest errors', async()=>{
  const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
  let r=await cli(['install','demo-skill','--dir',dest],'http://127.0.0.1:1');
  assert.equal(r.status,1); assert.match(r.out,/registry_unreachable/);
  const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'text/html'});res.end('<html>nope</html>')});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  try{
    r=await cli(['install','demo-skill','--dir',dest],`http://127.0.0.1:${server.address().port}`);
    assert.equal(r.status,1); assert.match(r.out,/invalid_registry_response/);
  } finally { server.close(); }
});

test('publish rejects directory without entry and empty directory', async()=>{
  const src=await mkdtemp(join(tmpdir(),'skill-src-'));
  await writeFile(join(src,'notes.txt'),'hi');
  let r=await cli(['publish',src,'--name','no-entry']);
  assert.equal(r.status,1); assert.match(r.out,/entry_not_found/);
  const empty=await mkdtemp(join(tmpdir(),'skill-empty-'));
  r=await cli(['publish',empty,'--name','empty-skill']);
  assert.equal(r.status,1); assert.match(r.out,/empty_skill_directory/);
});

test('publish rejects invalid name, invalid version and latest locally', async()=>{
  const src=await mkdtemp(join(tmpdir(),'skill-src-'));
  await writeFile(join(src,'SKILL.md'),'# Demo\n');
  let r=await cli(['publish',src,'--name','Bad/Name','--version','1.0.0']);
  assert.equal(r.status,1); assert.match(r.out,/invalid_skill_name/);
  r=await cli(['publish',src,'--name','good-name','--version','not-semver']);
  assert.equal(r.status,1); assert.match(r.out,/invalid_skill_version/);
  r=await cli(['publish',src,'--name','good-name','--version','latest']);
  assert.equal(r.status,1); assert.match(r.out,/invalid_skill_version/);
});

test('install and fork stand when hosted registration answers 501', async()=>{
  const files=[{path:'SKILL.md',data:'# Demo\n'}];
  const meta=files.map(f=>({path:f.path,integrity:'sha256-'+createHash('sha256').update(f.data).digest('hex'),size:Buffer.byteLength(f.data)}));
  const {server:fake,url}=await fakeRegistry(signedManifest(meta,'demo-skill'),files.map(f=>({path:f.path,contentBase64:Buffer.from(f.data).toString('base64')})),{registration501:true});
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    let r=await cli(['install','demo-skill','--dir',dest],url);
    assert.equal(r.status,0,r.out);
    assert.match(r.out,/Installed demo-skill@1\.0\.0/);
    assert.match(r.out,/Activation not registered/);
    assert.equal(await readFile(join(dest,'demo-skill','SKILL.md'),'utf8'),'# Demo\n');
    const forkDir=join(await mkdtemp(join(tmpdir(),'skill-fork-')),'out');
    r=await cli(['fork','demo-skill','--out',forkDir],url);
    assert.equal(r.status,0,r.out);
    assert.match(r.out,/Fork not registered/);
    assert.equal(await readFile(join(forkDir,'SKILL.md'),'utf8'),'# Demo\n');
  } finally { fake.close(); }
});

test('install name@latest resolves SemVer and fetches exact bundle; mismatches rejected', async()=>{
  const files=[{path:'SKILL.md',data:'# Demo\n'}];
  const meta=files.map(f=>({path:f.path,integrity:'sha256-'+createHash('sha256').update(f.data).digest('hex'),size:Buffer.byteLength(f.data)}));
  const bundle=files.map(f=>({path:f.path,contentBase64:Buffer.from(f.data).toString('base64')}));
  // 3+4: @latest installs the resolved SemVer; content requested by that
  // exact version, never by the word 'latest'.
  const reg=await fakeRegistry(signedManifest(meta,'demo-skill','1.2.3'),bundle);
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    const r=await cli(['install','demo-skill@latest','--dir',dest],reg.url);
    assert.equal(r.status,0,r.out);
    assert.match(r.out,/Installed demo-skill@1\.2\.3/);
    assert.equal(await readFile(join(dest,'demo-skill','SKILL.md'),'utf8'),'# Demo\n');
    assert.ok(reg.requests.includes('/v1/registry/skills/demo-skill?version=latest'),reg.requests.join(','));
    assert.ok(reg.requests.includes('/v1/registry/skills/demo-skill/content?version=1.2.3'),reg.requests.join(','));
    assert.ok(!reg.requests.some(u=>u.includes('/content?version=latest')));
  } finally { reg.server.close(); }
  // 6a: explicit version, manifest answers a different version -> rejected.
  const reg2=await fakeRegistry(signedManifest(meta,'demo-skill','2.0.0'),bundle);
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    const r=await cli(['install','demo-skill@1.0.0','--dir',dest],reg2.url);
    assert.equal(r.status,1); assert.match(r.out,/manifest_version_mismatch/);
  } finally { reg2.server.close(); }
  // 6b: @latest resolves, but bundle echoes a different version -> rejected.
  const reg3=await fakeRegistry(signedManifest(meta,'demo-skill','1.2.3'),bundle,{contentVersion:'9.9.9'});
  try{
    const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
    const r=await cli(['install','demo-skill@latest','--dir',dest],reg3.url);
    assert.equal(r.status,1); assert.match(r.out,/content_version_mismatch/);
  } finally { reg3.server.close(); }
});
