const utf8 = new TextEncoder()
const decodeText = new TextDecoder('utf-8', {fatal:true})
function encode(bytes) {
  let str='';for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(str).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
}
function decode(s) {return Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))}
const random = n=>encode(crypto.getRandomValues(new Uint8Array(n)))
const digestBytes = async str=>new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(str)))
const digest = async str=>[...await digestBytes(str)].map(v=>v.toString(16).padStart(2,'0')).join('')
async function aes(secret){return crypto.subtle.importKey('raw',decode(secret),{name:'AES-GCM'},false,['encrypt','decrypt'])}
async function seal(key,aad,value){const iv=crypto.getRandomValues(new Uint8Array(12));return encode(iv)+'.'+encode(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:utf8.encode(aad)},key,utf8.encode(JSON.stringify(value)))))}
async function unseal(key,aad,body){const [iv,data]=body.split('.');return JSON.parse(decodeText.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:utf8.encode(aad)},key,decode(data))))}
export function endpoint(value){const u=new URL(value);if(u.origin!==value || (u.protocol!=='https:' && !(u.protocol==='http:' && u.hostname==='127.0.0.1')))throw Error('需要 HTTPS 服务地址');return u.origin}
async function post(server,path,data,token){
  const r=await fetch(endpoint(server)+'/v1/'+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(data),mode:'cors',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(45000)})
  const value=await r.json();if(!r.ok)throw Object.assign(Error(value.error||'同步请求失败'),{status:r.status});return value
}
export function parsePair(link){
  const u=new URL(link,location.origin);if(u.origin!==location.origin || !u.hash.startsWith('#bs2-pair='))throw Error('不是当前 Bedtime 的配对入口')
  const v=JSON.parse(decodeText.decode(decode(u.hash.slice(10))));endpoint(v.server)
  if(v.v!==1||!['init','recover','join'].includes(v.kind)||!validKey(v.ticket)||(v.kind==='join'&&!validKey(v.wrap)))throw Error('配对入口格式错误');return v
}
const setupSlot={account:'bootstrap',drive:'browser-request'}
const setupPrefix='#bs2-setup='
export function parseSetupLink(link){
  const u=new URL(link,location.origin)
  if(u.origin!==location.origin || !u.hash.startsWith(setupPrefix))throw Error('不是当前 Bedtime 的开通链接')
  return endpoint(decodeURIComponent(u.hash.slice(setupPrefix.length)))
}
export async function prepareSetup(){
  let pending=await readDevice(setupSlot)
  if(!pending){
    const {publicKey,privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
    const pub=encode(new Uint8Array(await crypto.subtle.exportKey('raw',publicKey)))
    const candidate={pub,privateKey,seed:random(32),material:random(32)}
    pending=await vaultOp(setupSlot,'readwrite',(store,key)=>{
      const read=store.get(key)
      read.addEventListener('success',()=>{if(!read.result)store.add(candidate,key)})
      return read
    })||candidate
  }
  return encode(utf8.encode(JSON.stringify({v:1,pub:pending.pub,fingerprint:await digest(pending.material)})))
}
export const hasSetupRequest=async()=>!!await readDevice(setupSlot)
export const clearSetupRequest=()=>vaultOp(setupSlot,'readwrite',(store,key)=>store.delete(key))
export async function connectSetup(server,name){
  const pending=await readDevice(setupSlot)
  if(!pending)throw Error('请用最初复制部署说明的浏览器打开此链接')
  const {pub,privateKey,seed,material}=pending
  const token=encode(await digestBytes(JSON.stringify(['bs2-setup-device-v1',server,seed])))
  const authHash=await digest(token)
  const payload=JSON.stringify(['bs2-setup-v1',server,pub,authHash,name])
  const signature=encode(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,utf8.encode(payload))))
  await vaultOp({account:server,drive:'bootstrap-recovery'},'readwrite',(store,key)=>store.put(material,key))
  try {
    const {id,device}=await post(server,'bootstrap',{pub,authHash,name,signature})
    return {server,name,token,id,device,material}
  } catch(e) {
    if(e.status===401)throw Error('服务器尚未支持此开通方式，请让部署 AI 原位升级后重试')
    throw e
  }
}
const validKey=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s)
export async function beginPair(v,name,recovery){
  const token=random(32), material=v.kind==='join'?null:(v.kind==='recover'?recovery?.trim():random(32))
  if(v.kind!=='join'&&!validKey(material))throw Error('请输入原空间的恢复密钥')
  if(v.kind==='init' && typeof indexedDB!=='undefined')await vaultOp({account:v.server,drive:'bootstrap-recovery'},'readwrite',(s,k)=>s.put(material,k))
  const authHash=await digest(token);const result=await post(v.server,'claim',{ticket:v.ticket,name,authHash,...(material?{fingerprint:await digest(material)}:{})});
  if(v.kind==='join')return {v,name,token,code:(await digest(authHash)).slice(0,8),id:result.id}
  return {server:v.server,name,token,id:result.id,device:result.device,material}
}
export async function finishPair(pending){
  const {v,name,token,id}=pending;const r=await post(v.server,'finish',{ticket:v.ticket},token);if(r.waiting)return null
  const material=await unseal(await aes(v.wrap),'pair:'+v.ticket,r.envelope)
  if(!validKey(material)||await digest(material)!==r.fingerprint||r.id!==id)throw Error('恢复密钥校验失败')
  return {server:v.server,name,token,id,device:r.device,material}
}
const call=(d,path,b={})=>post(d.server,path,b,d.token)
export async function inviteDevice(d){const {ticket}=await call(d,'invite');const v={v:1,kind:'join',server:d.server,ticket,wrap:random(32)};return {v,link:location.origin+'/#bs2-pair='+encode(utf8.encode(JSON.stringify(v)))}}
export const pendingDevice=(d,v)=>call(d,'pending',{ticket:v.ticket})
export const approveDevice=async(d,v,code)=>call(d,'approve',{ticket:v.ticket,code,envelope:await seal(await aes(v.wrap),'pair:'+v.ticket,d.material)})
export const listDevices=d=>call(d,'devices')
export const revokeDevice=(d,id)=>call(d,'revoke',{id})
export async function verifyDevice(d){const key=await aes(d.material),challenge=random(16);await call(d,'probe-write',{cipher:await seal(key,d.device,challenge)});const r=await call(d,'probe-read');if(r.id!==d.id||r.fingerprint!==await digest(d.material)||await unseal(key,d.device,r.echo)!==challenge)throw Error('加密读写校验失败')}
export const binding=d=>({provider:'self',account:d.server,drive:d.id,root:'v1',label:new URL(d.server).host})
let vault
function openVault(){return vault ||=new Promise((resolve,reject)=>{const r=indexedDB.open('bs2-self-devices',1);r.onupgradeneeded=()=>r.result.createObjectStore('devices');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})}
async function vaultOp(space,mode,fn){const db=await openVault();return new Promise((resolve,reject)=>{const tx=db.transaction('devices',mode),req=fn(tx.objectStore('devices'),JSON.stringify([space.account,space.drive]));tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error||Error('设备凭据未能保存'))})}
export const stagedRecovery=server=>readDevice({account:server,drive:'bootstrap-recovery'})
export const rememberDevice=d=>vaultOp(binding(d),'readwrite',(store,id)=>store.put(d,id))
export const readDevice=s=>vaultOp(s,'readonly',(store,id)=>store.get(id))
export async function selfDrive(d){
  if(!d)throw Error('本机凭据已清除，请重新配对')
  const key=await aes(d.material),aad=(id,op,zone)=>JSON.stringify(['bs2:v1',d.id,id,op,zone]);return {
    async list(){const all=new Map();let after='';for(;;){const {heads}=await call(d,'heads',{after});for(const h of heads)all.set(h.id,h);if(heads.length<256)return all;const next=heads.at(-1).id;if(next===after)throw Error('无效的分页结果');after=next}},
    async create(){return {op:null}},
    async publish({id,op,zone,chat},head){const body=await seal(key,aad(id,op,zone),zone==='deleted'?null:chat);const r=await call(d,'write',{id,op,zone,body,base:head?.op||null});if(r.op!==op)throw Error('云端写入未确认');return r},
    async download(id,{op,zone}){const r=await call(d,'read',{id,op});const chat=await unseal(key,aad(id,op,zone),r.body);if(zone==='deleted'?chat!==null:(chat?.id!==id||!Array.isArray(chat.messages)))throw Error('同步正文不匹配');return chat}
  }
}
