// Trust protocol v1. The index rules run in process with a fixed clock; every
// test that opens a bundle runs the real CLI, with its real v2 verification.
import test from 'node:test'; import assert from 'node:assert/strict';
import {spawn} from 'node:child_process'; import {createServer} from 'node:http'; import {generateKeyPairSync} from 'node:crypto';
import {access, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import fsp from 'node:fs/promises'; import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os'; import {join, resolve} from 'node:path';
import {EMBEDDED_ANCHOR} from '../packages/cli/dist/trust/anchor.js';
import {bundlePath, encodeBundle} from '../packages/cli/dist/trust/bundle.js';
import {canonicalize, parseCanonical} from '../packages/cli/dist/trust/canonical.js';
import {rootFingerprint, TrustClient} from '../packages/cli/dist/trust/client.js';
import {DOMAINS, describeKey, signPayload} from '../packages/cli/dist/trust/keys.js';
import {assertIndexSuccessor, openIndex, openNextRoot, openTrustedRoot} from '../packages/cli/dist/trust/metadata.js';
import {directorySource} from '../packages/cli/dist/trust/source.js';
import {validSkillName, validVersion} from '../packages/control-plane/dist/server.js';
import {bundle, bytesOf, envelope, hex, indexDocument, initial, listed, NOW, recovery, rootDocument, rotation, testKey, writeRegistry} from './support/trust-fixtures.mjs';
import {vectors} from './vectors/generate.mjs';

const [root1,root2,root3,index1,index2,alice,alice2,mallory]=['root-1','root-2','root-3','index-1','index-2','author-1','author-2','mallory'].map(testKey);
const rules={validName:validSkillName,validVersion};
const temp=prefix=>mkdtemp(join(tmpdir(),`trust-${prefix}-`));
const code=expected=>error=>{assert.equal(error.code,expected,error.message); return true;};
const ROOT=rootDocument({root:[root1],index:[index1]}); const ROOT_BYTES=envelope('root',ROOT,[root1]);
const one=bundle('demo','1.0.0',alice), two=bundle('demo','1.1.0',alice);
const demo=(versions=[listed(one,alice)],keys=[initial(alice)])=>({name:'demo',keys,versions});
/** What the maintainers of a new registry would announce. */
const FIRST={epoch:1,version:1};
const signedIndex=(skills,options,signers=[index1])=>envelope('index',indexDocument(skills,options),signers);

/** A client with a fixed clock, already anchored, and the registry it reads. */
async function setup({root=ROOT_BYTES,now=NOW,minimum=FIRST}={}){
  const directory=await temp('state'), registry=await temp('registry'); let time=now;
  const refuse=()=>{throw new Error('bundles are tested through the CLI')};
  const client=new TrustClient({directory,checks:{...rules,verifyManifest:refuse},now:()=>time});
  await client.initialize({root,fingerprint:rootFingerprint(root)},minimum);
  return {client,directory,registry,clock:value=>{time=value},
    update:async content=>{await writeRegistry(registry,content); return client.update(directorySource(registry));}};
}
const cliPath=resolve('packages/cli/dist/index.js');
function cli(args,env={}){
  return new Promise((ok,reject)=>{
    const child=spawn(process.execPath,[cliPath,...args],{env:{...process.env,...env}});
    let out=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>out+=d);
    child.on('error',reject); child.on('close',status=>ok({status,out}));
  });
}
/** The same through the CLI, with documents that are valid today. */
const MINIMUM=['--minimum-epoch','1','--minimum-version','1'];
async function cliSetup(skills,bundles){
  const registry=await temp('registry'), state=join(await temp('home'),'trust'); const iso=days=>new Date(Date.now()+days*864e5).toISOString().slice(0,19)+'Z';
  const root=envelope('root',rootDocument({root:[root1],index:[index1],expires:iso(300)}),[root1]); let version=0;
  const publish=(next,more=[])=>writeRegistry(registry,{roots:[[1,root]],index:signedIndex(next,{version:++version,issuedAt:iso(-1),expires:iso(20)}),bundles:more});
  await publish(skills,bundles);
  const trust=(command,...args)=>cli(['trust',command,...args,'--state',state]);
  const anchor=['--root',join(registry,'roots/1.json'),'--fingerprint',rootFingerprint(root)];
  let r=await trust('init',...anchor,...MINIMUM); assert.equal(r.status,0,r.out);
  const update=async()=>{const r=await trust('update','--from',registry); assert.equal(r.status,0,r.out);};
  await update();
  return {registry,state,trust,anchor,verify:(skill,...args)=>trust('verify',skill,'--from',registry,...args),publish:async(...args)=>{await publish(...args); await update();}};
}
const rejected=(r,expected)=>{assert.equal(r.status,1,r.out); assert.match(r.out,new RegExp(`^${expected}(:|$)`,'m'));};
const accepted=(r,pattern=/^Verified /m)=>{assert.equal(r.status,0,r.out); assert.match(r.out,pattern);};

test('vectors: the published file matches the code byte for byte',async()=>{
  assert.equal(await readFile(new URL('vectors/trust-v1.json',import.meta.url),'utf8'),JSON.stringify(vectors(),null,2)+'\n');
});
test('canonical JSON does not depend on key order or language, and has one spelling',()=>{
  const value={b:1,a:{'é':1,z:2,'日本':3,10:4,9:5},list:['ñ','😀']};
  const reversed=v=>Array.isArray(v)?v.map(reversed):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).reverse().map(([k,x])=>[k,reversed(x)])):v;
  assert.equal(canonicalize(reversed(value)),canonicalize(value));
  assert.equal(canonicalize(value),'{"a":{"10":4,"9":5,"z":2,"é":1,"日本":3},"b":1,"list":["ñ","😀"]}');
  for(const text of ['{"a":1,"a":1}','{"b":1,"a":1}','{"a": 1}','\ufeff{"a":1}','{"a":1.0}','{"a":1}\n','{"a":"\\u00f1"}','{"a":1e2}']) assert.throws(()=>parseCanonical(Buffer.from(text),100),error=>['non_canonical_json','invalid_json'].includes(error.code),text);
  assert.throws(()=>parseCanonical(Buffer.from([0x22,0xff,0x22]),100),code('non_canonical_json'));
  for(const bad of [1.5,-0,NaN,2**53,undefined,()=>1,'\ud800',{a:undefined}]) assert.throws(()=>canonicalize(bad),code('non_canonical_json'));
});
test('serialization is the same under other languages',async()=>{
  for(const LC_ALL of ['C','da_DK.UTF-8','tr_TR.UTF-8']){
    const status=await new Promise(ok=>spawn(process.execPath,['tests/vectors/generate.mjs','--check'],{env:{...process.env,LC_ALL,LANG:LC_ALL}}).on('close',ok));
    assert.equal(status,0,LC_ALL);
  }
});

test('a valid index is accepted and remembered',async()=>{
  const s=await setup(); const result=await s.update({index:signedIndex([demo()])});
  assert.equal(result.firstIndex,true); assert.equal((await s.client.status()).index.version,1);
  assert.equal((await s.update({index:signedIndex([demo()])})).firstIndex,false);
});
test('invalid signatures and a manipulated index are rejected and change nothing',async()=>{
  const s=await setup(); await s.update({index:signedIndex([demo()])}); const before=await readFile(join(s.directory,'state.json'));
  const good=JSON.parse(signedIndex([demo()],{version:2}));
  const tampered=structuredClone(good); tampered.signed.skills[0].versions[0].digest='0'.repeat(64);
  const relabelled=JSON.parse(signedIndex([demo()],{version:2},[mallory])); relabelled.signatures[0].keyId=index1.keyId;
  const cases=[[bytesOf(tampered),'invalid_index_signature'],[bytesOf(relabelled),'invalid_index_signature'],
    [signedIndex([demo()],{version:2},[mallory]),'unknown_index_key'],[signedIndex([demo()],{version:2},[root1]),'unknown_index_key'],
    [bytesOf({...good,signatures:[]}),'unknown_index_key'],[Buffer.from(JSON.stringify(good,null,1)),'non_canonical_json'],[bytesOf({...good,extra:1}),'invalid_metadata'],
    [Buffer.concat([bytesOf(good),Buffer.from(' ')]),'non_canonical_json'],[Buffer.from('{'),'invalid_json']];
  for(const [index,expected] of cases) await assert.rejects(s.update({index}),code(expected));
  assert.deepEqual(await readFile(join(s.directory,'state.json')),before);
});
test('signatures never verify outside their domain',()=>{
  const document=indexDocument([]);
  const wrong=bytesOf({signed:document,signatures:[signPayload('root',document,index1.privateKey)]});
  assert.throws(()=>openIndex(wrong,ROOT,rules),code('invalid_index_signature'));
  // v2 bundle signatures cover bare JSON objects.
  const prefixes=Object.values(DOMAINS);
  for(const prefix of prefixes){assert.notEqual(prefix[0],'{'); assert.equal(prefixes.filter(other=>other.startsWith(prefix)).length,1);}
  const reused={name:'demo',keys:[initial(index1)],versions:[]};
  assert.throws(()=>openIndex(signedIndex([reused]),ROOT,rules),code('key_used_for_two_roles'));
  assert.throws(()=>openTrustedRoot(envelope('root',rootDocument({root:[root1],index:[root1]}),[root1])),code('key_used_for_two_roles'));
});
test('rollback, also before the first index, and two indexes with one number',async()=>{
  const s=await setup({minimum:{epoch:1,version:5}});
  await assert.rejects(s.update({index:signedIndex([demo()],{version:4})}),code('index_rollback'));
  await s.update({index:signedIndex([demo()],{version:7})});
  await assert.rejects(s.update({index:signedIndex([demo()],{version:6})}),code('index_rollback'));
  await assert.rejects(s.update({index:signedIndex([demo([listed(one,alice),listed(two,alice)])],{version:7})}),code('index_equivocation'));
  assert.equal((await s.client.status()).index.version,7);
});
test('expiration: of the index, of the root, and of what was already accepted',async()=>{
  const index=signedIndex([demo()]); const s=await setup();
  s.clock(Date.parse('2027-02-01T00:00:00Z')); await assert.rejects(s.update({index}),code('index_expired'));
  s.clock(Date.parse('2027-01-31T23:59:59Z')); await s.update({index});
  s.clock(Date.parse('2027-02-01T00:00:00Z')); await assert.rejects(s.client.verify('demo',directorySource(s.registry)),code('index_expired'));
  s.clock(Date.parse('2026-12-01T00:00:00Z')); await assert.rejects(s.update({index}),code('index_from_the_future'));
  s.clock(Date.parse('2028-01-01T00:00:00Z')); await assert.rejects(s.update({index}),code('root_expired'));
  s.clock(NOW); await assert.rejects(s.update({index:signedIndex([demo()],{version:2,expires:'2027-12-01T00:00:00Z'})}),code('invalid_metadata'));
});
test('a root is only anchored with its fingerprint; there is no embedded one yet',async()=>{
  assert.equal(EMBEDDED_ANCHOR,null);
  const client=async()=>new TrustClient({directory:await temp('state'),checks:rules});
  await assert.rejects((await client()).initialize(),code('no_trusted_root'));
  const other=envelope('root',rootDocument({root:[mallory],index:[index2]}),[mallory]);
  await assert.rejects((await client()).initialize({root:other,fingerprint:rootFingerprint(ROOT_BYTES)},FIRST),code('root_fingerprint_mismatch'));
  // A root next to the index is never a reason to trust it.
  const s=await setup(); await s.update({index:signedIndex([demo()])});
  await assert.rejects(s.update({roots:[[1,other],[2,envelope('root',rootDocument({version:2,root:[mallory],index:[index2]}),[mallory])]]}),code('unknown_root_key'));
  await assert.rejects(s.client.initialize({root:other,fingerprint:rootFingerprint(other)},FIRST),code('trust_state_already_initialized'));
});
/** A client that was never used, in a directory that does not exist yet. */
async function unused({now=NOW,anchor}={}){
  const directory=join(await temp('new'),'trust');
  return {directory,client:new TrustClient({directory,checks:rules,now:()=>now,...(anchor===undefined?{}:{anchor})}),
    untouched:()=>assert.rejects(access(directory),{code:'ENOENT'})};
}
const external=(bytes=ROOT_BYTES)=>({root:bytes,fingerprint:rootFingerprint(bytes)});
test('an external root needs an explicit and independent minimum',async()=>{
  for(const minimum of [undefined,{},{version:1},{epoch:1}]){
    const {client,untouched}=await unused(); await assert.rejects(client.initialize(external(),minimum),code('minimum_required')); await untouched();
  }
  for(const minimum of [{epoch:0,version:1},{epoch:1,version:0},{epoch:1,version:-3},{epoch:1,version:1.5},{epoch:'1',version:1},{epoch:1,version:2**53}]){
    const {client,untouched}=await unused(); await assert.rejects(client.initialize(external(),minimum),code('invalid_minimum'),JSON.stringify(minimum)); await untouched();
  }
  const {client}=await unused(); assert.deepEqual((await client.initialize(external(),{epoch:1,version:7})).minimum,{epoch:1,version:7});
  assert.deepEqual((await client.status()).minimum,{epoch:1,version:7});
});
test('a minimum below what the root or the embedded anchor allows is rejected',async()=>{
  // Its version would say nothing about the epoch in force.
  const second=envelope('root',rootDocument({epoch:2,root:[root1],index:[index2]}),[root1]);
  let s=await unused(); await assert.rejects(s.client.initialize(external(second),{epoch:1,version:9}),code('minimum_too_low')); await s.untouched();
  await s.client.initialize(external(second),{epoch:2,version:1});
  // The announced epoch may be ahead of the root: update must then reach it.
  s=await unused(); await s.client.initialize(external(),{epoch:2,version:1});
  const registry=await temp('registry'); await writeRegistry(registry,{index:signedIndex([demo()],{version:50})});
  await assert.rejects(s.client.update(directorySource(registry)),code('index_rollback'));

  const anchor={root:ROOT_BYTES.toString(),minimum:{epoch:1,version:5}};
  s=await unused({anchor}); await assert.rejects(s.client.initialize(undefined,{epoch:1,version:4}),code('minimum_too_low')); await s.untouched();
  assert.deepEqual((await s.client.initialize()).minimum,anchor.minimum);
  s=await unused({anchor}); assert.deepEqual((await s.client.initialize(undefined,{epoch:1,version:8})).minimum,{epoch:1,version:8});
  // An embedded anchor does not lend its minimum to another root.
  s=await unused({anchor}); await assert.rejects(s.client.initialize(external()),code('minimum_required')); await s.untouched();
});
test('an old index with an old root is not accepted by a new user',async()=>{
  const {client}=await unused(); await client.initialize(external(),{epoch:1,version:42});
  const registry=await temp('registry'); await writeRegistry(registry,{index:signedIndex([demo()],{version:41})});
  await assert.rejects(client.update(directorySource(registry)),code('index_rollback'));
  await writeRegistry(registry,{index:signedIndex([demo()],{version:42})}); assert.equal((await client.update(directorySource(registry))).index.version,42);
});
test('an expired root is not anchored; one about to expire is, with a warning',async()=>{
  const expires=Date.parse(ROOT.expires), anchor={root:ROOT_BYTES.toString(),minimum:FIRST};
  for(const now of [expires,expires+1000,expires+400*864e5]) for(const own of [external(),undefined]){
    const s=await unused({now,anchor}); await assert.rejects(s.client.initialize(own,FIRST),code('root_expired')); await s.untouched();
  }
  for(const [now,soon] of [[NOW,false],[expires-31*864e5,false],[expires-30*864e5,true],[expires-1000,true]]){
    const s=await unused({now}); const result=await s.client.initialize(external(),FIRST);
    assert.equal(result.rootExpiresSoon,soon); assert.equal((await s.client.status()).root.version,1);
  }
});
test('a failed initialization can simply be repeated',async()=>{
  const s=await unused(); const {rename}=fsp;
  for(const file of ['state.json','initialized']){
    fsp.rename=async(from,to)=>{if(to===join(s.directory,file)) throw new Error('disk failure'); return rename(from,to);}; syncBuiltinESMExports();
    try{await assert.rejects(s.client.initialize(external(),FIRST),/disk failure/);} finally {fsp.rename=rename; syncBuiltinESMExports();}
    assert.deepEqual(await readdir(s.directory),[],file); await assert.rejects(s.client.status(),code('trust_state_uninitialized'));
  }
  await s.client.initialize(external(),FIRST); assert.deepEqual((await readdir(s.directory)).sort(),['initialized','state.json']);
});
test('a rejected recovery leaves the damaged state where it was',async()=>{
  const s=await setup(); const path=join(s.directory,'state.json'); await writeFile(path,'damaged');
  const second=envelope('root',rootDocument({epoch:2,root:[root1],index:[index2]}),[root1]);
  await assert.rejects(s.client.recover({epoch:1,version:1},external(second)),code('minimum_too_low'));
  await assert.rejects(s.client.recover(undefined,external()),code('minimum_required'));
  s.clock(Date.parse(ROOT.expires)); await assert.rejects(s.client.recover(FIRST,external()),code('root_expired'));
  assert.equal(await readFile(path,'utf8'),'damaged'); assert.deepEqual((await readdir(s.directory)).sort(),['initialized','state.json']);
  s.clock(NOW);
  // Interrupted after setting the damaged state aside: still lost, never "unused".
  const {rename}=fsp; await rm(join(s.directory,'initialized'));
  fsp.rename=async(from,to)=>{if(to===path) throw new Error('disk failure'); return rename(from,to);}; syncBuiltinESMExports();
  try{await assert.rejects(s.client.recover(FIRST,external()),/disk failure/);} finally {fsp.rename=rename; syncBuiltinESMExports();}
  await assert.rejects(s.client.status(),code('trust_state_lost'));
  await s.client.recover(FIRST,external()); assert.equal((await s.client.status()).root.version,1);
});
test('CLI: trust init checks everything before it writes anything',async()=>{
  const dir=await temp('files'), iso=days=>new Date(Date.now()+days*864e5).toISOString().slice(0,19)+'Z';
  const file=async(name,days)=>{const bytes=envelope('root',rootDocument({root:[root1],index:[index1],expires:iso(days)}),[root1]); await writeFile(join(dir,name),bytes); return ['--root',join(dir,name),'--fingerprint',rootFingerprint(bytes)];};
  const good=await file('good.json',300), old=await file('old.json',-1), soon=await file('soon.json',5); const state=join(dir,'trust');
  const init=(...args)=>cli(['trust','init','--state',state,...args]);
  for(const [args,expected] of [[good,'minimum_required'],[[...good,'--minimum-version','3'],'minimum_required'],[[...good,'--minimum-epoch','1'],'minimum_required'],
    [[...good,'--minimum-epoch','0','--minimum-version','3'],'invalid_minimum'],[[...good,'--minimum-epoch','1','--minimum-version','03'],'invalid_minimum'],
    [[...old,...MINIMUM],'root_expired'],[MINIMUM,'no_trusted_root'],[[...good.slice(0,2),...MINIMUM],'root_and_fingerprint_required']]){
    const r=await init(...args); rejected(r,expected); await assert.rejects(access(state),{code:'ENOENT'},args.join(' '));
    if(expected==='minimum_required') assert.match(r.out,/--minimum-epoch.*--minimum-version.*another channel/);
  }
  let r=await init(...good,'--minimum-epoch','1','--minimum-version','3'); accepted(r,/Oldest index accepted: 1\.3$/m); assert.doesNotMatch(r.out,/Warning/);
  r=await cli(['trust','init','--state',join(dir,'other'),...soon,...MINIMUM]); accepted(r,/^Warning: this root expires on /m);
});
test('root rotation needs the old and the new key, one version at a time',async()=>{
  const next=(options={},signers=[root1,root2])=>envelope('root',rootDocument({version:2,root:[root2],index:[index2],...options}),signers);
  for(const [bytes,expected] of [[next({},[root2]),'unknown_root_key'],[next({},[root1]),'unknown_root_key'],[next({version:3}),'root_version_mismatch'],[next({version:1}),'root_version_mismatch']])
    assert.throws(()=>openNextRoot(bytes,ROOT),code(expected));
  assert.throws(()=>openNextRoot(next({epoch:1}),{...ROOT,epoch:2}),code('root_epoch_rollback'));
  // Two rotations at once: an old client walks through both.
  const s=await setup(); await s.update({index:signedIndex([demo()],{version:3})});
  const third=envelope('root',rootDocument({version:3,root:[root3],index:[index2]}),[root2,root3]);
  const result=await s.update({roots:[[2,next()],[3,third]],index:signedIndex([demo()],{version:4},[index2])});
  assert.equal(result.rootsAccepted,2); assert.equal(result.root.version,3);
  await assert.rejects(s.update({index:signedIndex([demo()],{version:5},[index1])}),code('unknown_index_key'));
});
test('an accepted root stays accepted when its index fails, so a removed key stays removed',async()=>{
  const s=await setup(); await s.update({index:signedIndex([demo()])});
  const next=envelope('root',rootDocument({version:2,root:[root1],index:[index2]}),[root1]);
  await assert.rejects(s.update({roots:[[2,next]],index:signedIndex([demo()],{version:2},[index1])}),code('unknown_index_key'));
  await rm(join(s.registry,'roots'),{recursive:true});
  await assert.rejects(s.update({}),code('unknown_index_key')); assert.equal((await s.client.status()).root.version,2);
  await assert.rejects(s.client.verify('demo',directorySource(s.registry)),code('unknown_index_key'));
});
test('a new epoch recovers from a stolen index key without reopening the door to old indexes',async()=>{
  const s=await setup(); await s.update({index:signedIndex([demo()],{version:Number.MAX_SAFE_INTEGER})});
  const next=envelope('root',rootDocument({version:2,epoch:2,root:[root1],index:[index2]}),[root1]);
  await assert.rejects(s.update({roots:[[2,next]],index:signedIndex([demo()],{version:1},[index2])}),code('index_rollback'));
  await s.update({index:signedIndex([demo()],{epoch:2,version:1},[index2])});
  assert.equal((await s.client.status()).index.epoch,2);
  await assert.rejects(s.update({index:signedIndex([demo()],{epoch:3,version:1},[index2])}),code('index_epoch_mismatch'));
});
test('thresholds count distinct keys of the role',()=>{
  const root=rootDocument({root:[root1,root2],rootThreshold:2,index:[index1]});
  assert.throws(()=>openTrustedRoot(envelope('root',root,[root1])),code('invalid_root_signature'));
  assert.throws(()=>openTrustedRoot(envelope('root',root,[root1,mallory])),code('invalid_root_signature'));
  const signature=signPayload('root',root,root1.privateKey);
  assert.throws(()=>openTrustedRoot(bytesOf({signed:root,signatures:[signature,signature]})),code('invalid_metadata'));
  assert.equal(openTrustedRoot(envelope('root',root,[root1,root2])).version,1);
});
test('history only grows: versions, keys and names cannot be reused or removed',async()=>{
  const base=indexDocument([demo([listed(one,alice),listed(two,alice,'revoked','malicious')])]);
  const next=(versions,keys)=>indexDocument([demo(versions,keys)],{version:2});
  const other=bundle('demo','1.0.0',alice,{contents:{'SKILL.md':'# otro\n'}});
  const cases=[[indexDocument([],{version:2}),'history_rewritten'],[next([listed(one,alice)]),'history_rewritten'],
    [next([listed(two,alice,'revoked','malicious'),listed(one,alice)]),'history_rewritten'],[next([listed(other,alice),listed(two,alice,'revoked','malicious')]),'version_reused'],
    [next([listed(one,alice),listed(two,alice)]),'revocation_undone'],[next([listed(one,alice),listed(two,alice,'yanked','broken')]),'revocation_undone'],
    [next([listed(one,alice),listed(two,alice,'revoked','malicious')],[initial(mallory)]),'history_rewritten']];
  for(const [index,expected] of cases) assert.throws(()=>assertIndexSuccessor(base,index),code(expected));
  // Same files, another manifest: the integrity is equal and the bundle is not.
  const reworded=bundle('demo','1.0.0',alice,{fields:{description:'otra'}}); assert.equal(reworded.manifest.integrity,one.manifest.integrity);
  assert.throws(()=>assertIndexSuccessor(base,next([{...listed(reworded,alice),size:one.size},listed(two,alice,'revoked','malicious')])),code('version_reused'));
  assertIndexSuccessor(base,next([listed(one,alice,'yanked','broken'),listed(two,alice,'revoked','malicious')],[initial(alice),recovery(alice2)]));
  assertIndexSuccessor(next([listed(one,alice,'yanked','broken')]),next([listed(one,alice)]));
  assert.throws(()=>openIndex(signedIndex([demo([listed(one,alice),listed(one,alice)])]),ROOT,rules),code('version_reused'));
  const s=await setup(); await s.update({index:signedIndex([demo()])});
  await assert.rejects(s.update({index:signedIndex([demo([listed(other,alice)])],{version:2})}),code('version_reused'));
});
test('malformed metadata is rejected even with a valid signature',()=>{
  const version=listed(one,alice);
  const skills=[[{...demo(),name:'../x'}],[{...demo(),name:'Demo'}],[demo(),demo()],[{...demo(),name:'z'},demo()],[{...demo(),extra:1}],[demo([],[])],
    [demo([{...version,version:'latest'}])],[demo([{...version,digest:'../../x'}])],[demo([{...version,size:0}])],[demo([{...version,status:'approved'}])],[demo([{...version,status:'revoked'}])],
    [demo([{...version,reason:'broken'}])],[demo([{...version,keyId:mallory.keyId}])],[demo([version],[recovery(alice)])],[demo([version],[initial(alice),initial(alice2)])],[demo([version],[initial(alice),recovery(alice)])],
    [demo([listed(two,alice2),version],[initial(alice),rotation('demo',alice,alice2)])],[demo([version],[{...initial(alice),keyId:mallory.keyId}])]];
  for(const list of skills) assert.throws(()=>openIndex(signedIndex(list),ROOT,rules),error=>['invalid_metadata','key_id_mismatch'].includes(error.code),JSON.stringify(list).slice(0,200));
  for(const options of [{version:0},{version:'2'},{epoch:'1'},{issuedAt:'2027-01-01'},{expires:'2027-02-01T00:00:00.000Z'},{expires:'2027-01-01T00:00:00Z'}])
    assert.throws(()=>openIndex(signedIndex([],options),ROOT,rules),code('invalid_metadata'),JSON.stringify(options));
  for(const fields of [{formatVersion:2},{type:'skillshub-root'}]) assert.throws(()=>openIndex(envelope('index',{...indexDocument([]),...fields},[index1]),ROOT,rules),error=>['unsupported_format_version','invalid_metadata'].includes(error.code));
  const borrowed={...initial(mallory),keyId:alice.keyId}; assert.throws(()=>openIndex(signedIndex([demo([listed(one,alice)],[borrowed])]),ROOT,rules),code('key_id_mismatch'));
  const {publicKey:rsa}=generateKeyPairSync('rsa',{modulusLength:2048}); assert.throws(()=>describeKey(rsa),code('invalid_public_key'));
});
test('an author rotation must be signed by the previous key, for that name',()=>{
  const open=keys=>openIndex(signedIndex([demo([listed(one,alice)],keys)]),ROOT,rules);
  open([initial(alice),rotation('demo',alice,alice2)]);
  assert.throws(()=>open([initial(alice),rotation('other',alice,alice2)]),code('invalid_author_rotation'));
  assert.throws(()=>open([initial(alice),{...rotation('demo',mallory,alice2)}]),code('invalid_author_rotation'));
});

test('CLI: verifies a real bundle, pins its key and writes no file of the skill',async()=>{
  const s=await cliSetup([demo()],[one]);
  let r=await s.verify('demo@1.0.0'); accepted(r); assert.match(r.out,/first use, now pinned/); assert.match(r.out,/Signed does not mean safe/);
  r=await s.verify('demo'); accepted(r); assert.doesNotMatch(r.out,/first use/);
  assert.deepEqual((await readdir(s.state)).sort(),['initialized','state.json']);
  rejected(await s.verify('nobody'),'skill_not_found'); rejected(await s.verify('demo@9.0.0'),'version_not_found'); rejected(await s.verify('../x'),'invalid_skill_name');
  assert.match((await s.trust('status')).out,new RegExp(alice.keyId));
});
test('CLI: nothing from a skill is executed',async()=>{
  const marker=join(await temp('marker'),'executed'); const script=`#!/bin/sh\ntouch ${marker}\n`;
  const hostile=bundle('demo','1.0.0',alice,{contents:{'index.js':`require('fs').writeFileSync(${JSON.stringify(marker)},'')`,'package.json':JSON.stringify({scripts:{prepare:`touch ${marker}`}}),'scripts/install.sh':script,'SKILL.md':`!\`touch ${marker}\``}});
  const s=await cliSetup([demo([listed(hostile,alice)])],[hostile]);
  accepted(await s.verify('demo'),/4 files/); await assert.rejects(access(marker));
});
test('CLI: an altered bundle, or one signed by somebody else, is rejected',async()=>{
  const s=await cliSetup([demo()],[one]); const path=join(s.registry,bundlePath(one.digest));
  await writeFile(path,Buffer.from(one.bytes.toString().replace('Skill de prueba','Skill de Prueba'))); rejected(await s.verify('demo'),'bundle_digest_mismatch');
  await writeFile(path,Buffer.concat([one.bytes,Buffer.from(' ')])); rejected(await s.verify('demo'),'bundle_digest_mismatch');
  await rm(path); rejected(await s.verify('demo'),'bundle_not_found');
  // Even when the index vouches for the hash, the author signature decides.
  const check=async(item,expected,entry=listed(item,alice))=>{const r=await cliSetup([demo([entry])],[item]); rejected(await r.verify('demo'),expected); assert.match((await r.trust('status')).out,/^Root 1, expires \S+\nIndex 1\.1, expires \S+\n$/);};
  await check(bundle('demo','1.0.0',alice,{signer:mallory}),'invalid_manifest_signature');
  await check(bundle('demo','1.0.0',mallory),'bundle_key_mismatch');
  await check(bundle('other','1.0.0',alice),'bundle_identity_mismatch');
  await check(bundle('demo','1.0.0',alice),'bundle_identity_mismatch',{...listed(bundle('demo','1.0.0',alice),alice),version:'2.0.0'});
  await check(one,'bundle_integrity_mismatch',{...listed(one,alice),integrity:'sha256-'+'0'.repeat(64)});
  await check(bundle('demo','1.0.0',alice,{contents:{'SKILL.md':'#','../evil':'x'}}),'unsafe_file_path');
  const repacked=files=>({...one,...encodeBundle(one.manifest,files)});
  await check(repacked([{path:'SKILL.md',contentBase64:Buffer.from('# other\n').toString('base64')}]),'file_integrity_mismatch');
  await check(repacked([]),'bundle_file_count_mismatch');
  const claims={...one.manifest,status:undefined}; const text=JSON.stringify({...claims,status:'approved'});
  const bytes=bytesOf({type:'skillshub-bundle',formatVersion:1,manifest:text,files:[]}); const {createHash}=await import('node:crypto');
  await check({...one,bytes,digest:createHash('sha256').update(bytes).digest('hex'),size:bytes.length},'invalid_bundle');
});
/** A bundle built by hand: `encodeBundle` refuses to write an invalid one. */
function rawBundle(item,{manifest=item.manifest,files,text=JSON.stringify(manifest)}={}){
  const bytes=bytesOf({type:'skillshub-bundle',formatVersion:1,manifest:text,files:files??JSON.parse(item.bytes).files});
  return {...item,manifest:{...item.manifest},bytes,digest:hex(bytes),size:bytes.length};
}
test('CLI: a field that the author did not sign is rejected, also with a valid hash, index and signature',async()=>{
  const plain=one.manifest, forked=bundle('demo','1.0.0',alice,{fields:{forkedFrom:{name:'other',version:'1.0.0'}}}).manifest;
  const withFile=change=>({...plain,files:plain.files.map(file=>({...file,...change}))});
  const signature=plain.signature, last=signature.at(-1);
  // The decoders of base64 and PEM ignore what they do not know.
  const loose=signature.slice(0,-1)+String.fromCharCode(last.charCodeAt(0)+1); assert.deepEqual(Buffer.from(loose,'base64url'),Buffer.from(signature,'base64url'));
  const content=JSON.parse(one.bytes).files;
  const cases=[
    ['top level',{manifest:{...plain,installScript:'curl x | sh'}},'invalid_manifest'],['prototype name',{text:JSON.stringify(plain).replace('{','{"__proto__":{"a":1},')},'invalid_manifest'],
    ['file entry',{manifest:withFile({executable:true})},'invalid_manifest'],['forkedFrom',{manifest:{...forked,forkedFrom:{...forked.forkedFrom,url:'https://x'}}},'invalid_manifest'],
    ['content entry',{files:content.map(file=>({...file,mode:'755'}))},'invalid_bundle'],['content text',{files:content.map(file=>({...file,contentBase64:file.contentBase64+'#hidden'}))},'invalid_bundle'],
    ['signature text',{manifest:{...plain,signature:signature+'.hidden'}},'invalid_manifest'],['signature spelling',{manifest:{...plain,signature:loose}},'invalid_manifest'],
    ['key text',{manifest:{...plain,publicKey:'hidden\n'+plain.publicKey}},'invalid_manifest'],
    ...['status','score','changelog'].map(field=>[field,{manifest:{...plain,[field]:field==='score'?100:'approved'}},'invalid_bundle']),
    ['missing entry',{manifest:{...plain,entry:undefined}},'invalid_manifest'],['type of a field',{manifest:{...plain,description:{text:'x'}}},'invalid_manifest'],['dependencies',{manifest:{...plain,dependencies:[{name:'x'}]}},'invalid_manifest'],
    ['list',{text:'[]'},'invalid_manifest'],['null',{text:'null'},'invalid_manifest'],['legacy',{manifest:{...plain,manifestVersion:1}},'unsupported_manifest_version'],
  ];
  for(const [label,change,expected] of cases){
    const item=rawBundle(one,change); const s=await cliSetup([demo([listed(item,alice)])],[item]);
    const r=await s.verify('demo'); assert.equal(r.status,1,label); assert.match(r.out,new RegExp(`^${expected}:`,'m'),`${label}: ${r.out}`);
    assert.doesNotMatch((await s.trust('status')).out,/^demo/m,label);
  }
});
test('CLI: every optional field of a v2 manifest is still accepted',async()=>{
  const cases=[{description:undefined,license:undefined},{repository:'https://example.com/x',dependencies:['a','b']},{forkedFrom:{name:'other',version:'1.0.0'}},{forkedFrom:{name:'other',version:'1.0.0',integrity:one.manifest.integrity}},{description:''}];
  for(const fields of cases){const item=bundle('demo','1.0.0',alice,{fields}); const s=await cliSetup([demo([listed(item,alice)])],[item]); accepted(await s.verify('demo'));}
  // The signature has always covered an absent list as an empty one.
  const {dependencies,...rest}=one.manifest; const item=rawBundle(one,{manifest:rest}); const s=await cliSetup([demo([listed(item,alice)])],[item]); accepted(await s.verify('demo'));
});
test('a bundle is written without what a registry assigned, and never with unknown fields',()=>{
  const files=JSON.parse(one.bytes).files;
  assert.equal(encodeBundle({...one.manifest,status:'approved',score:98,changelog:['x']},files).digest,one.digest);
  assert.throws(()=>encodeBundle({...one.manifest,featured:true},files),code('invalid_manifest'));
  assert.throws(()=>encodeBundle(one.manifest,[{...files[0],mode:'755'}]),code('invalid_bundle'));
});
test('CLI: yanked and revoked are different',async()=>{
  const s=await cliSetup([demo([listed(one,alice),listed(two,alice)])],[one,two]); accepted(await s.verify('demo'),/demo@1\.1\.0/);
  await s.publish([demo([listed(one,alice),listed(two,alice,'yanked','broken')])]);
  accepted(await s.verify('demo'),/demo@1\.0\.0/); rejected(await s.verify('demo@1.1.0'),'version_yanked');
  accepted(await s.verify('demo@1.1.0','--allow-yanked'),/withdrawn \(broken\)/);
  await s.publish([demo([listed(one,alice),listed(two,alice,'revoked','malicious')])]);
  // Already verified and pinned here before: refused all the same.
  rejected(await s.verify('demo@1.1.0'),'version_revoked'); rejected(await s.verify('demo@1.1.0','--allow-yanked'),'version_revoked');
  await s.publish([demo([listed(one,alice,'revoked','malicious'),listed(two,alice,'revoked','malicious')])]);
  rejected(await s.verify('demo'),'no_active_version');
});
test('CLI: an author key changes only with the previous key or with the user',async()=>{
  const next=bundle('demo','2.0.0',alice2);
  let s=await cliSetup([demo()],[one]); accepted(await s.verify('demo'));
  await s.publish([demo([listed(one,alice),listed(next,alice2)],[initial(alice),rotation('demo',alice,alice2)])],[next]);
  accepted(await s.verify('demo'),/changed, now pinned/); accepted(await s.verify('demo@1.0.0'));
  assert.match((await s.trust('status')).out,new RegExp(`demo  ${alice2.keyId}`));

  s=await cliSetup([demo()],[one]); accepted(await s.verify('demo'));
  await s.publish([demo([listed(one,alice),listed(next,alice2)],[initial(alice),recovery(alice2)])],[next]);
  rejected(await s.verify('demo'),'author_key_changed'); rejected(await s.verify('demo','--accept-author-key',mallory.keyId),'author_key_changed'); rejected(await s.verify('demo','--accept-author-key',alice2.keyId.slice(0,16)),'author_key_changed');
  accepted(await s.verify('demo@1.0.0')); assert.match((await s.trust('status')).out,new RegExp(`demo  ${alice.keyId}`));
  accepted(await s.verify('demo','--accept-author-key',alice2.keyId),/changed, now pinned/); accepted(await s.verify('demo'));
});
test('CLI: a verified version cannot change in a new epoch either',async()=>{
  const s=await cliSetup([demo()],[one]); accepted(await s.verify('demo'));
  const expires=new Date(Date.now()+20*864e5).toISOString().slice(0,19)+'Z', issuedAt=new Date(Date.now()-864e5).toISOString().slice(0,19)+'Z';
  const other=bundle('demo','1.0.0',alice,{contents:{'SKILL.md':'# otro\n'}});
  await writeRegistry(s.registry,{roots:[[2,envelope('root',rootDocument({version:2,epoch:2,root:[root1],index:[index2],expires}),[root1])]],index:signedIndex([demo([listed(other,alice)])],{epoch:2,issuedAt,expires},[index2]),bundles:[other]});
  rejected(await s.trust('update','--from',s.registry),'version_reused');
});
/** The root and the index of a new epoch, as after a stolen index key. */
async function nextEpoch(s,skills,{version=1,bundles=[]}={}){
  const iso=days=>new Date(Date.now()+days*864e5).toISOString().slice(0,19)+'Z';
  await writeRegistry(s.registry,{roots:[[2,envelope('root',rootDocument({version:2,epoch:2,root:[root1],index:[index2],expires:iso(300)}),[root1])]],
    index:signedIndex(skills,{epoch:2,version,issuedAt:iso(-1),expires:iso(20)},[index2]),bundles});
  return (...args)=>s.trust('update','--from',s.registry,...args);
}
test('CLI: a verified version does not disappear silently in a new epoch, nor come back changed',async()=>{
  const s=await cliSetup([demo([listed(one,alice),listed(two,alice)])],[one,two]); accepted(await s.verify('demo@1.0.0'));
  const other=bundle('demo','1.0.0',alice,{contents:{'SKILL.md':'# otro\n'}}); const state=()=>readFile(join(s.state,'state.json'),'utf8').then(JSON.parse);
  const before=await state();
  for(const skills of [[],[demo([listed(two,alice)])]]){
    const update=await nextEpoch(s,skills); let r=await update(); rejected(r,'verified_version_removed'); assert.match(r.out,/demo@1\.0\.0/);
    // Only that exact version can be accepted.
    rejected(await update('--accept-removed','demo@1.1.0'),'verified_version_removed');
    for(const wrong of ['demo','@1.0.0','demo@latest','1.0.0-ab']) rejected(await update('--accept-removed',wrong),'invalid_removed_version');
    const now=await state(); assert.equal(now.index,before.index); assert.deepEqual(now.pins,before.pins);
  }
  // Never verified here: demo@1.1.0 may go without asking.
  let update=await nextEpoch(s,[]); accepted(await update('--accept-removed','demo@1.0.0'),/no longer listed: demo@1\.0\.0/);
  assert.deepEqual((await state()).pins,before.pins); rejected(await s.verify('demo@1.0.0'),'skill_not_found');
  update=await nextEpoch(s,[],{version:2}); accepted(await update(),/^Index 2\.2 accepted/m);
  // Back with another content, whatever the user accepts; back as it was.
  update=await nextEpoch(s,[demo([listed(other,alice)])],{version:3,bundles:[other]}); rejected(await update(),'version_reused'); rejected(await update('--accept-removed','demo@1.0.0'),'version_reused');
  update=await nextEpoch(s,[demo()],{version:3}); accepted(await update(),/^Index 2\.3 accepted/m); accepted(await s.verify('demo@1.0.0'));
  // Inside an epoch nothing is removed, and there is no way to accept it.
  update=await nextEpoch(s,[],{version:4}); rejected(await update('--accept-removed','demo@1.0.0'),'history_rewritten');
});
test('CLI: in a new epoch a verified version can be revoked without asking',async()=>{
  const s=await cliSetup([demo()],[one]); accepted(await s.verify('demo'));
  const update=await nextEpoch(s,[demo([listed(one,alice,'revoked','key_compromise')])]); accepted(await update(),/^Index 2\.1 accepted/m);
  rejected(await s.verify('demo@1.0.0','--allow-yanked'),'version_revoked');
});
test('CLI: a lost or damaged state stops everything until the user recovers it',async()=>{
  const s=await cliSetup([demo()],[one]); await s.publish([demo()]); await s.publish([demo()]); accepted(await s.verify('demo'));
  const recover=(...minimum)=>s.trust('recover','--minimum-epoch','1','--minimum-version',...minimum,...s.anchor);
  rejected(await recover('1'),'trust_state_not_lost'); let next=4;
  for(const [damage,expected] of [[()=>rm(join(s.state,'state.json')),'trust_state_lost'],[()=>writeFile(join(s.state,'state.json'),'{"stateVersion":1'),'trust_state_corrupt']]){
    await damage();
    rejected(await s.trust('update','--from',s.registry),expected); rejected(await s.verify('demo'),expected); rejected(await s.trust('init',...s.anchor,...MINIMUM),expected);
    let r=await cli(['trust','recover','--state',s.state,...s.anchor]); assert.equal(r.status,1); assert.match(r.out,/--minimum-epoch/);
    r=await s.trust('recover','--minimum-epoch','1','--minimum-version','3'); rejected(r,'no_trusted_root');
    r=await recover(String(next)); accepted(r,new RegExp(`Oldest index accepted: 1\\.${next++}$`,'m'));
    rejected(await s.trust('update','--from',s.registry),'index_rollback'); rejected(await s.verify('demo'),'no_index');
    await s.publish([demo()]); accepted(await s.verify('demo'),/first use/);
  }
  assert.equal((await readdir(s.state)).filter(name=>name.includes('damaged')).length,1);
  await rm(s.state,{recursive:true}); rejected(await s.trust('update','--from',s.registry),'trust_state_uninitialized');
  accepted(await s.trust('init',...s.anchor,'--minimum-epoch','1','--minimum-version','99'),/1\.99$/m); rejected(await s.trust('update','--from',s.registry),'index_rollback');
});
test('CLI: two processes do not write the state at once',async()=>{
  const s=await cliSetup([demo()],[one]); await writeFile(join(s.state,'lock'),'1'); const before=await readFile(join(s.state,'state.json'));
  rejected(await s.verify('demo'),'trust_state_busy'); assert.deepEqual(await readFile(join(s.state,'state.json')),before); await rm(join(s.state,'lock'));
  const results=await Promise.all([1,2,3,4].map(()=>s.verify('demo'))); assert.ok(results.some(r=>r.status===0));
  for(const r of results) if(r.status) rejected(r,'trust_state_busy');
  accepted(await s.verify('demo'));
});
test('CLI: what `publish` sends today becomes a valid bundle without signing again',async()=>{
  const src=await temp('skill'), home=await temp('home'); await mkdir(join(src,'references'));
  await writeFile(join(src,'SKILL.md'),'---\nname: real\ndescription: Prueba\n---\n# Real\n'); await writeFile(join(src,'references','a.md'),'ñ\n');
  let sent; const server=createServer((req,res)=>{let raw=''; req.on('data',d=>raw+=d); req.on('end',()=>{sent=JSON.parse(raw); res.end('{"skill":{"status":"pending"}}')})});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  try{const r=await cli(['publish',src,'--name','real','--version','1.0.0','--license','MIT'],{HOME:home,REGISTRY_URL:`http://127.0.0.1:${server.address().port}`}); assert.equal(r.status,0,r.out);} finally {server.close()}
  const {createPublicKey}=await import('node:crypto'); const author={...describeKey(createPublicKey(sent.manifest.publicKey))};
  const real={manifest:sent.manifest,...encodeBundle(sent.manifest,sent.files)};
  const forked=bundle('forked','0.1.0',alice,{fields:{forkedFrom:{name:'real',version:'1.0.0',integrity:sent.manifest.integrity}}});
  const s=await cliSetup([{name:'forked',keys:[initial(alice)],versions:[listed(forked,alice)]},{name:'real',keys:[initial(author)],versions:[listed(real,author)]}],[real,forked]);
  accepted(await s.verify('real@1.0.0'),/2 files/); accepted(await s.verify('forked'));
});
test('offline signing: keys from OpenSSL-style PEM, rotation and no rewriting',async()=>{
  const dir=await temp('offline'); const at=name=>join(dir,name); const put=(name,value)=>writeFile(at(name),typeof value==='string'?value:JSON.stringify(value));
  const run=(...args)=>new Promise(ok=>{const c=spawn(process.execPath,['scripts/trust-sign.mjs',...args],{stdio:['ignore','pipe','pipe']}); let out=''; c.stdout.on('data',d=>out+=d); c.stderr.on('data',d=>out+=d); c.on('close',status=>ok({status,out}))});
  for(const [name,key] of [['root1',root1],['root2',root2],['index',index1],['alice',alice]]) await put(`${name}.pem`,key.privateKey.export({type:'pkcs8',format:'pem'}));
  await put('alice2.pub',alice2.pem); await put('r1',ROOT); await put('r2',rootDocument({version:2,root:[root2],index:[index1]}));
  assert.equal(JSON.parse((await run('public','--key',at('root1.pem'))).out).keyId,root1.keyId);
  let r=await run('root','--key',at('root1.pem'),'--in',at('r1'),'--out',at('1.json')); assert.equal(r.status,0,r.out); assert.deepEqual(await readFile(at('1.json')),ROOT_BYTES);
  assert.match(r.out,new RegExp(rootFingerprint(ROOT_BYTES))); assert.equal((await run('root','--key',at('root1.pem'),'--in',at('r1'),'--out',at('1.json'))).status,1);
  r=await run('root','--key',at('root1.pem'),'--in',at('r2'),'--out',at('half.json'),'--previous',at('1.json')); assert.match(r.out,/do not publish/);
  r=await run('root','--key',at('root2.pem'),'--in',at('half.json'),'--out',at('2.json'),'--previous',at('1.json')); assert.match(r.out,/Root 2 complete/); openNextRoot(await readFile(at('2.json')),ROOT);
  const index=(name,document,...rest)=>put(name,document).then(()=>run('index','--key',at('index.pem'),'--in',at(name),'--out',at('index.json'),'--root',at('1.json'),...rest));
  assert.equal((await index('i1',indexDocument([demo()]))).status,1);
  r=await index('i1',indexDocument([demo()]),'--first'); assert.equal(r.status,0,r.out);
  r=await index('i2',indexDocument([],{version:2}),'--previous',at('index.json')); assert.equal(r.status,1); assert.match(r.out,/history_rewritten/);
  r=await index('i2',indexDocument([demo()]),'--previous',at('index.json')); assert.match(r.out,/must be larger/);
  r=await run('rotate-author','--key',at('alice.pem'),'--name','demo','--new-key',at('alice2.pub')); assert.deepEqual(JSON.parse(r.out).entry,rotation('demo',alice,alice2));
});
/** Runs trust-sign.mjs in a directory of its own, with the test keys. */
async function offline(){
  const dir=await temp('offline'); const at=name=>join(dir,name); const put=(name,value)=>writeFile(at(name),Buffer.isBuffer(value)||typeof value==='string'?value:JSON.stringify(value));
  for(const [name,key] of Object.entries({root1,root2,index1,index2})) await put(`${name}.pem`,key.privateKey.export({type:'pkcs8',format:'pem'}));
  const run=(...args)=>new Promise(ok=>{const c=spawn(process.execPath,[resolve('scripts/trust-sign.mjs'),...args],{cwd:dir,stdio:['ignore','pipe','pipe']}); let out=''; c.stdout.on('data',d=>out+=d); c.stderr.on('data',d=>out+=d); c.on('close',status=>ok({status,out}))});
  /** Signs `document`; nothing may be written when it is rejected. */
  const index=async(document,expected,...args)=>{
    await rm(at('out.json'),{force:true}); await put('next.json',document); const r=await run('index','--in','next.json','--out','out.json',...args);
    if(expected instanceof RegExp) accepted(r,expected); else {rejected(r,expected); await assert.rejects(access(at('out.json')),{code:'ENOENT'});}
    return r;
  };
  return {at,put,run,index};
}
test('offline signing: an invalid previous index is never the reference',async()=>{
  const {put,index}=await offline(); await put('1.json',ROOT_BYTES);
  const good=JSON.parse(signedIndex([demo()])), next=indexDocument([demo([listed(one,alice),listed(two,alice)])],{version:2}); const key=['--key','index1.pem','--root','1.json','--previous','previous.json'];
  const tampered=structuredClone(good); tampered.signed.skills[0].versions=[];
  const relabelled=JSON.parse(signedIndex([demo()],{},[mallory])); relabelled.signatures[0].keyId=index1.keyId;
  for(const [label,previous,expected] of [
    ['not JSON','{','invalid_json'],['empty','','invalid_json'],['not canonical',JSON.stringify(good,null,1),'non_canonical_json'],['cut',signedIndex([demo()]).subarray(0,-20),'invalid_json'],
    ['only the document',canonicalize(good.signed),'invalid_metadata'],['no signatures',bytesOf({...good,signatures:[]}),'unknown_index_key'],['without the list',bytesOf({signed:good.signed}),'invalid_metadata'],
    ['changed after signing',bytesOf(tampered),'invalid_index_signature'],['signature of another key',bytesOf(relabelled),'invalid_index_signature'],['unknown key',signedIndex([demo()],{},[mallory]),'unknown_index_key'],
    ['unknown field',signedIndex([{...demo(),extra:1}]),'invalid_metadata'],['invalid version',signedIndex([demo()],{version:0}),'invalid_metadata'],['another document',ROOT_BYTES,'unknown_index_key'],
  ]){await put('previous.json',previous); await index(next,expected,...key).catch(error=>{error.message=`${label}: ${error.message}`; throw error;});}
  await put('previous.json',signedIndex([demo()])); await index(next,/^Index 1\.2 signed/m,...key);
  await index(indexDocument([],{version:2}),'history_rewritten',...key);
});
test('offline signing: the previous index is checked with the root of its time',async()=>{
  const {put,index}=await offline(); const fingerprint=rootFingerprint(ROOT_BYTES);
  const second=envelope('root',rootDocument({version:2,root:[root2],index:[index2]}),[root1,root2]), third=envelope('root',rootDocument({version:3,root:[root2],index:[index2]}),[root2]);
  await put('1.json',ROOT_BYTES); await put('2.json',second); await put('3.json',third); await put('previous.json',signedIndex([demo()]));
  const next=indexDocument([demo([listed(one,alice),listed(two,alice)])],{version:2});
  const args=(root,...chain)=>['--key','index2.pem','--root',root,'--previous','previous.json',...chain.flatMap(path=>['--previous-root',path])];
  const r=await index(next,'unknown_index_key',...args('2.json')); assert.match(r.out,/--previous-root/);
  await index(next,'previous_fingerprint_required',...args('2.json','1.json'));
  await index(next,'root_fingerprint_mismatch',...args('2.json','1.json'),'--previous-fingerprint',rootFingerprint(second));
  await index(next,'unknown_root_key',...args('3.json','1.json'),'--previous-fingerprint',fingerprint);
  // Signed by an attacker and by nobody else, although the new root names the real key.
  const forged=envelope('root',rootDocument({root:[root1,mallory],index:[mallory]}),[mallory]); await put('forged.json',forged); await put('real.json',signedIndex([demo()])); await put('previous.json',signedIndex([],{},[mallory]));
  await index(next,'root_fingerprint_mismatch',...args('2.json','forged.json'),'--previous-fingerprint',fingerprint);
  await index(next,'unknown_index_key',...args('2.json','1.json'),'--previous-fingerprint',fingerprint);
  await put('previous.json',signedIndex([demo()]));
  await index(next,/^Index 1\.2 signed/m,...args('2.json','1.json'),'--previous-fingerprint',fingerprint);
  await index(next,/^Index 1\.2 signed/m,...args('3.json','1.json','2.json'),'--previous-fingerprint',fingerprint);
  await index(indexDocument([],{version:2}),'history_rewritten',...args('2.json','1.json'),'--previous-fingerprint',fingerprint);
  // Renewing the root with the same index key needs nothing else.
  await put('previous.json',signedIndex([demo()],{version:2},[index2])); await index({...next,version:3},/^Index 1\.3 signed/m,...args('3.json'));
});
test('offline signing: a new epoch keeps the published versions',async()=>{
  const {put,index}=await offline(); await put('1.json',ROOT_BYTES); await put('2.json',envelope('root',rootDocument({version:2,epoch:2,root:[root1],index:[index2]}),[root1]));
  await put('previous.json',signedIndex([demo([listed(one,alice),listed(two,alice)])],{version:9}));
  // The index key may stay the same: the root of that time is needed anyway.
  await put('same.json',envelope('root',rootDocument({version:2,epoch:2,root:[root1],index:[index1]}),[root1]));
  const r0=await index(indexDocument([],{epoch:2}),'index_epoch_mismatch','--key','index1.pem','--root','same.json','--previous','previous.json'); assert.match(r0.out,/--previous-root/);
  const args=['--key','index2.pem','--root','2.json','--previous','previous.json','--previous-root','1.json','--previous-fingerprint',rootFingerprint(ROOT_BYTES)];
  const next=versions=>indexDocument(versions?[demo(versions)]:[],{epoch:2,version:1}); const other=bundle('demo','1.0.0',alice,{contents:{'SKILL.md':'# otro\n'}});
  const r=await index(next(),'published_version_removed',...args); assert.match(r.out,/demo@1\.0\.0/);
  await index(next([listed(one,alice)]),'published_version_removed',...args,'--accept-removed','demo@1.0.0');
  await index(next([listed(one,alice)]),/^Index 2\.1 signed/m,...args,'--accept-removed','demo@1.1.0');
  await index(next([listed(other,alice),listed(two,alice)]),'version_reused',...args,'--accept-removed','demo@1.0.0');
  await index(next([listed(one,alice),listed(two,alice,'revoked','key_compromise')]),/^Index 2\.1 signed/m,...args);
});
test('offline signing: partial roots are kept, and an invalid previous root is not called partial',async()=>{
  const {at,put,run}=await offline(); const base=rootDocument({root:[root1,root2],rootThreshold:2,index:[index1]});
  await put('r1',base); let r=await run('root','--key','root1.pem','--in','r1','--out','half.json'); accepted(r,/^Still incomplete, do not publish/m);
  await put('r2',{...base,version:2}); r=await run('root','--key','root1.pem','--in','r2','--out','2.json','--previous','half.json'); rejected(r,'invalid_root_signature'); await assert.rejects(access(at('2.json')),{code:'ENOENT'});
  accepted(await run('root','--key','root2.pem','--in','half.json','--out','1.json'),/^Root 1 complete/m);
  accepted(await run('root','--key','root1.pem','--in','r2','--out','half2.json','--previous','1.json'),/^Still incomplete, do not publish/m);
  accepted(await run('root','--key','root2.pem','--in','half2.json','--out','2.json','--previous','1.json'),/^Root 2 complete/m);
  await put('unsigned.json',bytesOf({signed:base,signatures:[]})); await rm(at('2.json')); rejected(await run('root','--key','root1.pem','--in','r2','--out','2.json','--previous','unsigned.json'),'unknown_root_key'); await assert.rejects(access(at('2.json')),{code:'ENOENT'});
});
