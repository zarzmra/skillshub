// Deterministic documents for the trust tests. Every key comes from a public
// label: they protect nothing and must never be anchored in a client.
import {createHash, createPrivateKey, createPublicKey, sign} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises'; import {dirname, join} from 'node:path';
import {canonicalize} from '../../packages/cli/dist/trust/canonical.js';
import {bundlePath, encodeBundle} from '../../packages/cli/dist/trust/bundle.js';
import {describeKey, signPayload} from '../../packages/cli/dist/trust/keys.js';
import {authorRotationPayload} from '../../packages/cli/dist/trust/metadata.js';

export const hex=data=>createHash('sha256').update(data).digest('hex');
export function testKey(label){
  const seed=createHash('sha256').update(`skillshub trust test key: ${label}`).digest();
  const privateKey=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]),format:'der',type:'pkcs8'});
  const publicKey=createPublicKey(privateKey);
  return {privateKey,...describeKey(publicKey),pem:publicKey.export({type:'spki',format:'pem'}).toString()};
}
const entry=({keyId,publicKey})=>({keyId,publicKey});
const byKey=(a,b)=>a.keyId<b.keyId?-1:1;
const role=(keys,threshold=1)=>({threshold,keys:keys.map(entry).sort(byKey)});
export const bytesOf=value=>Buffer.from(canonicalize(value));
export const NOW=Date.parse('2027-01-10T00:00:00Z');

export function rootDocument({version=1,epoch=1,expires='2028-01-01T00:00:00Z',root,index,rootThreshold=1,indexThreshold=1}){
  return {type:'skillshub-root',formatVersion:1,version,epoch,expires,root:role(root,rootThreshold),index:role(index,indexThreshold)};
}
export function envelope(domain,signed,signers){return bytesOf({signed,signatures:signers.map(key=>signPayload(domain,signed,key.privateKey)).sort(byKey)});}

/** A v2 bundle with the format that `publish` writes. */
export function bundle(name,version,author,{contents={'SKILL.md':`# ${name} ${version}\n`},fields={},signer=author}={}){
  const files=Object.entries(contents).map(([path,data])=>({path,integrity:'sha256-'+hex(data),size:Buffer.byteLength(data)}));
  const payload={manifestVersion:2,name,version,description:`Skill de prueba ${name}`,license:'MIT',repository:undefined,entry:'SKILL.md',dependencies:[],files,forkedFrom:undefined,integrity:'sha256-'+hex(JSON.stringify(files)),...fields};
  const manifest={...payload,signature:sign(null,Buffer.from(JSON.stringify(payload)),signer.privateKey).toString('base64url'),publicKey:author.pem};
  return {manifest,...encodeBundle(manifest,Object.entries(contents).map(([path,data])=>({path,contentBase64:Buffer.from(data).toString('base64')})))};
}
export const listed=({manifest,digest,size},author,status='active',reason)=>({version:manifest.version,digest,size,integrity:manifest.integrity,keyId:author.keyId,status,...(reason?{reason}:{})});
export const initial=key=>({...entry(key),authorization:{type:'initial'}});
export const recovery=key=>({...entry(key),authorization:{type:'recovery'}});
export const rotation=(name,from,to)=>({...entry(to),authorization:{type:'rotation',signature:signPayload('authorRotation',authorRotationPayload(name,from.keyId,to.keyId),from.privateKey).signature}});
export function indexDocument(skills,{version=1,epoch=1,issuedAt='2027-01-01T00:00:00Z',expires='2027-02-01T00:00:00Z'}={}){
  return {type:'skillshub-index',formatVersion:1,epoch,version,issuedAt,expires,skills};
}
/** Writes a registry copy: `{roots:[bytes], index, bundles:[{digest, bytes}]}`. */
export async function writeRegistry(directory,{roots=[],index,bundles=[]}){
  const put=async(path,bytes)=>{await mkdir(dirname(join(directory,path)),{recursive:true}); await writeFile(join(directory,path),bytes);};
  for(const [version,bytes] of roots) await put(`roots/${version}.json`,bytes);
  if(index) await put('index.json',index);
  for(const item of bundles) await put(bundlePath(item.digest),item.bytes);
}
