import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {generateKeyPairSync, sign, createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, readFile, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os'; import {join} from 'node:path';

const port=18788, base=`http://127.0.0.1:${port}`;
let proc, home;
function cli(args, registry=base){
  return new Promise((resolve,reject)=>{
    const child=spawn('node',['packages/cli/dist/index.js',...args],{env:{...process.env,REGISTRY_URL:registry,HOME:home}});
    let out=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>out+=d);
    child.on('error',reject); child.on('close',status=>resolve({status,out}));
  });
}
test.before(async()=>{
  home=await mkdtemp(join(tmpdir(),'skillshub-home-'));
  proc=spawn('node',['packages/control-plane/dist/server.js'],{env:{...process.env,PORT:String(port),PUBLIC_BASE_URL:base},stdio:'ignore'});
  for(let i=0;i<50;i++){try{if((await fetch(base+'/healthz')).ok)return}catch{} await new Promise(r=>setTimeout(r,100))}
  throw new Error('server_not_ready');
});
test.after(()=>proc.kill());

test('publish pending -> approve -> install complete bundle -> fork copies files', async()=>{
  const src=await mkdtemp(join(tmpdir(),'skill-src-'));
  await mkdir(join(src,'scripts'));
  await writeFile(join(src,'SKILL.md'),'# Demo\nDo the thing.\n');
  await writeFile(join(src,'scripts','run.txt'),'real content\n');
  let r=await cli(['publish',src,'--name','demo-skill','--version','1.0.0']);
  assert.equal(r.status,0,r.out);
  assert.match(r.out,/status: pending \(not approved yet\)/);
  assert.doesNotMatch(r.out,/^Published/m);
  // publisher key protected
  assert.equal((await stat(join(home,'.skillshub','publisher.json'))).mode & 0o777, 0o600);
  // pending cannot install
  const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
  r=await cli(['install','demo-skill','--dir',dest]);
  assert.equal(r.status,1); assert.match(r.out,/skill_not_approved/);
  // approve with distinct reviewer
  let res=await fetch(base+'/v1/skills/demo-skill/approval',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ownerId:'a',reviewerId:'b'})});
  assert.equal((await res.json()).status,'approved');
  r=await cli(['install','demo-skill','--dir',dest]);
  assert.equal(r.status,0,r.out); assert.match(r.out,/Installed demo-skill@1\.0\.0 \(2 files, integrity verified\)/);
  assert.equal(await readFile(join(dest,'demo-skill','SKILL.md'),'utf8'),'# Demo\nDo the thing.\n');
  assert.equal(await readFile(join(dest,'demo-skill','scripts','run.txt'),'utf8'),'real content\n');
  const manifest=JSON.parse(await readFile(join(dest,'demo-skill','skillshub.json'),'utf8'));
  assert.equal(manifest.manifestVersion,2); assert.equal(manifest.files.length,2); assert.ok(manifest.signature);
  // no silent overwrite, --force replaces
  r=await cli(['install','demo-skill','--dir',dest]);
  assert.equal(r.status,1); assert.match(r.out,/destination_not_empty/);
  r=await cli(['install','demo-skill','--dir',dest,'--force']);
  assert.equal(r.status,0,r.out);
  // fork copies content, provenance, no inherited signature
  const forkDir=join(await mkdtemp(join(tmpdir(),'skill-fork-')),'out');
  r=await cli(['fork','demo-skill','--out',forkDir]);
  assert.equal(r.status,0,r.out);
  assert.equal(await readFile(join(forkDir,'scripts','run.txt'),'utf8'),'real content\n');
  const forkManifest=JSON.parse(await readFile(join(forkDir,'skillshub.json'),'utf8'));
  assert.equal(forkManifest.name,'demo-skill-fork');
  assert.equal(forkManifest.forkedFrom.name,'demo-skill');
  assert.equal(forkManifest.signature,undefined);
  assert.equal(forkManifest.publicKey,undefined);
  assert.equal(forkManifest.integrity,manifest.integrity);
});

test('seed/legacy skill without signed bundle is rejected, not fake-installed', async()=>{
  const dest=await mkdtemp(join(tmpdir(),'skill-dest-'));
  const r=await cli(['install','agentic-awesome-skills','--dir',dest]);
  assert.equal(r.status,1); assert.match(r.out,/unverifiable_skill_content/);
});

function fakeRegistry(manifest, files){
  return new Promise(resolve=>{
    const server=createServer((req,res)=>{
      res.writeHead(200,{'content-type':'application/json'});
      if(req.url.endsWith('/content')) return res.end(JSON.stringify({files}));
      if(req.url==='/v1/activation') return res.end(JSON.stringify({active:true}));
      return res.end(JSON.stringify({manifest}));
    });
    server.listen(0,'127.0.0.1',()=>resolve({server,url:`http://127.0.0.1:${server.address().port}`}));
  });
}
function signedManifest(fileMeta){
  const pair=generateKeyPairSync('ed25519');
  const pub=pair.publicKey.export({type:'spki',format:'pem'}).toString();
  const integrity='sha256-'+createHash('sha256').update(JSON.stringify([...fileMeta].sort((a,b)=>a.path.localeCompare(b.path)))).digest('hex');
  const unsigned={manifestVersion:2,name:'evil-skill',version:'1.0.0',description:undefined,license:undefined,repository:undefined,entry:fileMeta[0].path,dependencies:[],files:fileMeta,forkedFrom:undefined,integrity};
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
