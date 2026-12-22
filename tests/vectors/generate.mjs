#!/usr/bin/env node
// Writes trust-v1.json, or with --check fails if it would change.
import {readFileSync, writeFileSync} from 'node:fs'; import {pathToFileURL} from 'node:url';
import {canonicalize} from '../../packages/cli/dist/trust/canonical.js';
import {DOMAINS} from '../../packages/cli/dist/trust/keys.js';
import {authorRotationPayload} from '../../packages/cli/dist/trust/metadata.js';
import {bundle, envelope, hex, indexDocument, initial, listed, rootDocument, rotation, testKey} from '../support/trust-fixtures.mjs';

const file=new URL('trust-v1.json',import.meta.url);
export function vectors(){
  const keys=Object.fromEntries(['root-1','root-2','index-1','index-2','author-1','author-2'].map(label=>[label,testKey(label)]));
  const one=rootDocument({root:[keys['root-1']],index:[keys['index-1']]});
  const two=rootDocument({version:2,epoch:2,root:[keys['root-2']],index:[keys['index-2']]});
  const first=bundle('demo','1.0.0',keys['author-1'],{contents:{'SKILL.md':'# Demo\n','references/ñ.md':'Texto con ñ\n'}});
  const second=bundle('demo','1.1.0',keys['author-2']);
  const handover=rotation('demo',keys['author-1'],keys['author-2']);
  const index=indexDocument([{name:'demo',keys:[initial(keys['author-1']),handover],versions:[listed(first,keys['author-1'],'yanked','broken'),listed(second,keys['author-2'])]}]);
  const root1=envelope('root',one,[keys['root-1']]).toString();
  return {
    note:'TEST ONLY. Private keys are SHA-256("skillshub trust test key: " + label) used as an Ed25519 seed. Never trust them.',
    domains:DOMAINS,
    canonical:[
      {input:'{"b":1,"a":[true,null,"\\u00f1"],"\\u20ac":2,"\\ud83d\\ude00":3,"\\ufb33":4}'},
      {input:'{"10":1,"9":2,"Z":3,"a":4,"aa":5,"ab":6,"\\u00e4":7,"z":8}'},
    ].map(({input})=>({input,output:canonicalize(JSON.parse(input))})),
    keys:Object.fromEntries(Object.entries(keys).map(([label,{keyId,publicKey}])=>[label,{keyId,publicKey}])),
    root1,rootFingerprint1:hex(root1),
    root2:envelope('root',two,[keys['root-1'],keys['root-2']]).toString(),
    index1:envelope('index',index,[keys['index-1']]).toString(),
    index2:envelope('index',{...index,epoch:2},[keys['index-2']]).toString(),
    authorRotation:{payload:canonicalize(authorRotationPayload('demo',keys['author-1'].keyId,keys['author-2'].keyId)),signature:handover.authorization.signature},
    bundles:[first,second].map(({digest,size,bytes})=>({digest,size,bytes:bytes.toString()})),
  };
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const text=JSON.stringify(vectors(),null,2)+'\n';
  if(!process.argv.includes('--check')) writeFileSync(file,text);
  else if(readFileSync(file,'utf8')!==text){console.error('trust vectors changed'); process.exitCode=1;}
  else console.log('trust vectors up to date');
}
