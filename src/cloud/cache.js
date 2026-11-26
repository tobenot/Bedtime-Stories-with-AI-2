import { cloudSpace, spaceSuffix } from './space.js'

let dbPromise
function database() {
  if(!cloudSpace) throw new Error('未选择云空间')
  if(!dbPromise) dbPromise=new Promise((resolve,reject)=>{
    const request=indexedDB.open((cloudSpace.provider==='self'?'bs2-self':'bs2-onedrive')+spaceSuffix,1)
    request.onupgradeneeded=()=>{for(const name of ['chats','meta','kv']) request.result.createObjectStore(name)}
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)
  })
  return dbPromise
}
const read=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})
async function transact(mode,run) {
  const db=await database();const tx=db.transaction(['chats','meta','kv'],mode)
  const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('云空间保存失败'))});done.catch(()=>{})
  try { const result=await run({chats:tx.objectStore('chats'),meta:tx.objectStore('meta'),kv:tx.objectStore('kv')});await done;return result }
  catch(e){try{tx.abort()}catch{} throw e}
}
const plain=value=>JSON.parse(JSON.stringify(value))
const indexItem=c=>({id:c.id,title:c.title,createdAt:c.createdAt,createdAtMs:c.createdAtMs,mode:c.mode,messageCount:c.messages?.length||0})
const list=async(s,zone)=>{const meta=await read(s.meta.getAll());return Promise.all(meta.filter(x=>x.zone===zone).map(x=>read(s.chats.get(x.id))))}
async function write(s,id,chat,zone,op,base) {
  if(chat) s.chats.put(plain(chat),id);else s.chats.delete(id)
  s.meta.put({id,zone,op,base,index:zone==='cold'?indexItem(chat):null},id)
}
async function edit(s,chat,zone,id=chat.id) {
  const [before,meta]=await Promise.all([read(s.chats.get(id)),read(s.meta.get(id))]);if(meta?.zone===zone && JSON.stringify(before)===JSON.stringify(chat||undefined))return
  if(!meta && zone==='deleted')return
  await write(s,id,chat,zone,crypto.randomUUID(),meta?.base||null)
}
const notify=()=>globalThis.dispatchEvent(new Event('bs2-cloud-dirty'))
async function mutation(run){const result=await transact('readwrite',run);notify();return result}
let displayed=new Map()
export function rememberView(chats){displayed=new Map(chats.map(c=>[c.id,JSON.stringify(c)]))}
async function saveHot(s,arr,current,deleted=[]) {
  for(const c of arr) if(displayed.get(c.id)!==JSON.stringify(c)) await edit(s,c,'hot')
  for(const id of deleted)await edit(s,null,'deleted',id)
  s.kv.put(current||null,'current')
}
export const cloudStorage={
  remember:rememberView,
  async loadChatStorageData(){return transact('readonly',async s=>{const chats=await list(s,'hot'); rememberView(chats);return {savedHistory:JSON.stringify(chats),savedCurrentChatId:await read(s.kv.get('current')),source:'onedrive-cache'}})},
  async saveHot(arr,current,deleted){const stable=plain(arr);if(!deleted?.length && stable.every(c=>displayed.get(c.id)===JSON.stringify(c)))return;await mutation(s=>saveHot(s,stable,current,deleted));rememberView(stable)},
  async saveChatStorageData(raw,current){return this.saveHot(JSON.parse(raw),current,[])},
  async readHistoryRaw(){return transact('readonly',async s=>JSON.stringify(await list(s,'hot')))},
  async saveCurrentChatIdStorageData(id){return transact('readwrite',s=>s.kv.put(id||null,'current'))},
  async loadArchiveIndex(){return transact('readonly',async s=>(await read(s.meta.getAll())).filter(x=>x.zone==='cold').map(x=>x.index))},
  async getArchivedChat(id){return transact('readonly',s=>read(s.chats.get(id)))},
  async getAllArchivedChats(){return transact('readonly',s=>list(s,'cold'))},
  async archiveChatsStorageData(chats,hot,id){await mutation(async s=>{for(const c of chats)await edit(s,c,'cold');await saveHot(s,hot,id)});rememberView(hot)},
  async archiveChatStorageData(chat,hot,id){return this.archiveChatsStorageData([chat],hot,id)},
  async restoreChatFromArchiveStorageData(id,hot,current){return mutation(async s=>{const c=await read(s.chats.get(id));if(!c)return;await edit(s,c,'hot');await saveHot(s,hot,current);return c})},
  async deleteArchivedChatStorageData(id){return mutation(s=>edit(s,null,'deleted',id))},
  async replaceAllStorageData({hotHistory,archivedChats,currentChatId}){await mutation(async s=>{for(const c of archivedChats)await edit(s,c,'cold');for(const c of hotHistory)await edit(s,c,'hot');s.kv.put(currentChatId||null,'current')});rememberView(hotHistory)},
  async clearChatStorageData(){throw Error('云存档读取失败，请导出或重试，不自动清空')}
}
export const records=()=>transact('readonly',s=>read(s.meta.getAll()))
export const getBody=id=>transact('readonly',s=>read(s.chats.get(id)))
export const loadRevision=id=>transact('readonly',async s=>({meta:await read(s.meta.get(id)),chat:await read(s.chats.get(id))}))
export const acknowledge=(id,op)=>transact('readwrite',async s=>{const m=await read(s.meta.get(id));if(m){m.base=op;s.meta.put(m,id)}})
export async function receive(id,head,chat){
  return transact('readwrite',async s=>{
    const m=await read(s.meta.get(id));if(m?.base===head.op)return false
    if(m?.op===head.op){s.meta.put({...m,base:head.op},id);return false}
    if(m && m.op!==m.base && m.zone==='deleted' && chat){
      const forkId=head.op;if(!await read(s.meta.get(forkId)))await edit(s,{...chat,id:forkId,title:(chat.title||'新对话')+'（恢复分支）'},head.zone);s.meta.put({...m,base:head.op},id);return true
    }
    if(m && m.op!==m.base && m.zone!=='deleted'){
      const local=await read(s.chats.get(id));if(JSON.stringify(local)!==JSON.stringify(chat)||m.zone!==head.zone){
        const forkId=m.op;if(!await read(s.meta.get(forkId)))await edit(s,{...local,id:forkId,title:(local.title||'新对话')+'（分支）'},m.zone)
      }
    }
    await write(s,id,chat,head.zone,head.op,head.op);return true
  })
}
