import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { synchronize } from '../src/cloud/synchronize.js'

const binding={account:'account',drive:'drive',root:'root'}
globalThis.sessionStorage={getItem:()=>JSON.stringify(binding)}
globalThis.localStorage={getItem:()=>{throw Error('云缓存读取了本地旧存档')}}
globalThis.dispatchEvent=()=>true
const request=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
async function device(label){
  const factory=new IDBFactory();globalThis.indexedDB=factory
  const open=factory.open('bs2-chat-db',2);open.onupgradeneeded=()=>open.result.createObjectStore('kv');const db=await request(open)
  const raw=JSON.stringify([{id:label,messages:[{content:label}]}]);await request(db.transaction('kv','readwrite').objectStore('kv').put(raw,'chat_history'))
  const cache=await import(`../src/cloud/cache.js?device=${label}`)
  const snapshot=await cache.cloudStorage.loadChatStorageData();assert.deepEqual(JSON.parse(snapshot.savedHistory),[]);assert.deepEqual(await cache.records(),[])
  return {cache,checkLocal:async()=>assert.equal(await request(db.transaction('kv').objectStore('kv').get('chat_history')),raw)}
}
const A=await device('local-A'),B=await device('local-B');const heads=new Map(),bodies=new Map()
const drive={list:async()=>new Map(heads),create:async id=>({id}),publish:async(row,head)=>{assert.equal(head.op,heads.get(row.id)?.op);const h={id:row.id,zone:row.zone,op:row.op};heads.set(row.id,h);bodies.set(row.op,structuredClone(row.chat));return h},download:async(_,h)=>structuredClone(bodies.get(h.op))}
const sync=async d=>{for(let i=0;i<5;i++){if(!(await synchronize(drive,d.cache)).again)return}throw Error('未收敛')}
const save=(d,c)=>d.cache.cloudStorage.saveHot([c],c.id,[])
const view=d=>d.cache.cloudStorage.loadChatStorageData().then(x=>JSON.parse(x.savedHistory))
const chat={id:'shared',title:'测试',mode:'game',messages:[{id:'m1',content:'first'}],protection:{enabled:true},metadata:{gameMode:{state:{turn:3}}}}
await save(A,chat);await sync(A);await sync(B);assert.deepEqual((await view(B))[0],chat)
const edit=(c,text)=>({...c,messages:[...c.messages,{id:text,content:text}]})
await save(A,edit(chat,'computer'));await save(B,edit(chat,'phone'));await sync(A);await sync(B);await sync(A);await sync(B)
for(const d of [A,B]){const v=await view(d);assert.equal(v.length,2);assert.deepEqual(v.map(c=>c.messages.at(-1).content).sort(),['computer','phone']);assert.ok(v.every(c=>c.protection.enabled && c.metadata.gameMode.state.turn===3))}
const original=(await view(A)).find(c=>c.id==='shared');const others=(await view(A)).filter(c=>c.id!=='shared');await A.cache.cloudStorage.archiveChatStorageData(original,others,others[0].id);await sync(A);await sync(B);assert.equal((await B.cache.cloudStorage.getAllArchivedChats())[0].id,'shared');await B.cache.cloudStorage.deleteArchivedChatStorageData('shared');await sync(B);await sync(A);assert.equal((await A.cache.cloudStorage.getAllArchivedChats()).length,0);assert.equal(heads.get('shared').zone,'deleted')
await A.checkLocal();await B.checkLocal();console.log('PASS: two isolated local histories, cloud-only transfer, offline forks, screen lock and game state, archive and deletion')
