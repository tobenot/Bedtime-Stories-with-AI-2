import { cloudSpace } from './space.js'

import siteRegistration from '../config/onedrive.json'

const clientId = siteRegistration.clientId
export const configured = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(clientId || '')
const scopes = ['https://graph.microsoft.com/Files.ReadWrite.AppFolder']
const endpoint = 'https://graph.microsoft.com/v1.0'
async function hashBytes(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('')}
let clientPromise
async function client() {
  if (!configured) throw new Error('本站尚未启用微软登录。纯本地空间照常可用。')
  if (!clientPromise) clientPromise = import('@azure/msal-browser').then(async ({ PublicClientApplication }) => {
    const app = new PublicClientApplication({ auth: { clientId, authority: 'https://login.microsoftonline.com/consumers', redirectUri: new URL('onedrive-auth.html', location.href).href }, cache: { cacheLocation: 'localStorage' } })
    await app.initialize()
    return app
  })
  return clientPromise
}
async function response(r) {
  if (!r.ok) {
    const error = new Error(({401:'请重新登录 OneDrive',403:'微软未授权访问应用文件夹',429:'微软请求繁忙，稍后重试',507:'OneDrive 空间不足'})[r.status] || `OneDrive 请求失败（${r.status}）`)
    error.status = r.status
    error.retryAfter = Math.max(0, Number(r.headers.get('Retry-After')) || 0)
    throw error
  }
  return r.status === 204 ? null : r.json()
}
async function graph(token, path, init = {}) {
  const url = new URL(path.startsWith('/') ? endpoint + path : path)
  if (url.origin !== 'https://graph.microsoft.com' || !url.pathname.startsWith('/v1.0/')) throw new Error('无效的文件分页地址')
  return response(await fetch(url, {...init, cache:'no-store', headers: {...init.headers, Authorization: `Bearer ${token}`}}))
}
export async function connectAccount() {
  const app = await client()
  const login = await app.loginPopup({ scopes, prompt:'select_account' })
  const root = await graph(login.accessToken,'/me/drive/special/approot?$select=id,parentReference')
  if (!root.id || !root.parentReference?.driveId) throw new Error('未能识别个人 OneDrive')
  return {account:login.account.homeAccountId, drive:root.parentReference.driveId, root:root.id, label:login.account.username}
}
export async function openDrive() {
  const app = await client()
  const account = app.getAccountByHomeId(cloudSpace.account)
  if (!account) throw new Error('请重新登录 OneDrive')
  const call = async (path,init) => {
    let token
    try { token = (await app.acquireTokenSilent({account,scopes})).accessToken } catch { throw new Error('请重新登录 OneDrive') }
    return graph(token,path,init)
  }
  const item = id => `/drives/${encodeURIComponent(cloudSpace.drive)}/items/${encodeURIComponent(id)}`
  const json = (method,body,headers={}) => ({method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
  const folder = async (parent,name) => {
    const path = `${item(parent)}:/${encodeURIComponent(name)}`
    try { return await call(path) } catch(e) { if(e.status !== 404) throw e }
    try { return await call(`${item(parent)}/children`,json('POST',{name,folder:{},'@microsoft.graph.conflictBehavior':'fail'})) }
    catch(e) { if(e.status !== 409) throw e; return call(path) }
  }
  const version = await folder(cloudSpace.root,'v1')
  const [heads,bodies] = await Promise.all([folder(version.id,'heads'),folder(version.id,'bodies')])
  const parse = h => {
    if (!h.folder || !h.eTag) throw new Error('云版本入口异常，已保留本机数据')
    const d = JSON.parse(h.description || 'null')
    if (d && (d.v !== 1 || !d.op || !['hot','cold','deleted'].includes(d.zone))) throw new Error('云存档版本不兼容')
    return {op:d?.op,zone:d?.zone,body:d?.body,digest:d?.digest,item:h.id,tag:h.eTag}
  }
  return {
    async list() {
      const result = new Map(); let url = `${item(heads.id)}/children?$select=id,name,eTag,folder,description`
      while (url) { const data = await call(url); for(const h of data.value) result.set(h.name,parse(h)); url = data['@odata.nextLink'] }
      return result
    },
    async create(id) { return parse(await folder(heads.id,id)) },
    async publish(row,head) {
      let body = null, digest = null
      if(row.zone !== 'deleted') {
        const blob = new Blob([JSON.stringify(row.chat)],{type:'application/json'})
        digest=await hashBytes(await blob.arrayBuffer())
        const target = `${item(bodies.id)}:/${encodeURIComponent(row.op)}.json:`
        if(blob.size <= 4*1024*1024) body = await call(`${target}/content`,{method:'PUT',headers:{'Content-Type':'application/json'},body:blob})
        else {
          const session = await call(`${target}/createUploadSession`,json('POST',{item:{'@microsoft.graph.conflictBehavior':'replace'}}))
          let offset=0
          while(offset<blob.size) {
            const end=Math.min(blob.size,offset+10*320*1024)
            const part=await response(await fetch(session.uploadUrl,{method:'PUT',headers:{'Content-Range':`bytes ${offset}-${end-1}/${blob.size}`},body:blob.slice(offset,end)}))
            if(part.id) {body=part;break} offset=Number(part.nextExpectedRanges?.[0]?.split('-')[0]); if(!Number.isSafeInteger(offset)||offset<end) throw new Error('上传未确认，请重试')
          }
        }
        if(!body?.id) throw new Error('上传未获确认')
      }
      const desc={v:1,op:row.op,zone:row.zone,digest,body:body?.id||null}
      const updated=await call(item(head.item),json('PATCH',{description:JSON.stringify(desc)},{'If-Match':head.tag}));if(parse(updated).op!==row.op)throw Error('云端写入尚未确认')
      if(head.body && head.body !== desc.body) {
        try { const old=await call(item(head.body));if(old.parentReference?.id===bodies.id && old.name===`${head.op}.json`)await call(item(head.body),{method:'DELETE',headers:{'If-Match':old.eTag}}) } catch {}
      }
      return desc
    },
    async download(id,head) {
      if(head.zone==='deleted') return null
      const file=await call(item(head.body)); if(file.parentReference?.id !== bodies.id || file.name !== `${head.op}.json`) throw new Error('云正文与版本不匹配')
      const url=new URL(file['@microsoft.graph.downloadUrl']); if(url.protocol!=='https:') throw new Error('无效的下载地址')
      const reply=await fetch(url,{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'});if(!reply.ok)throw Error('正文下载失败，请重试');const bytes=await reply.arrayBuffer();if(head.digest && await hashBytes(bytes)!==head.digest)throw Error('正文校验失败，本机存档已保留');const chat=JSON.parse(new TextDecoder().decode(bytes))
      if(chat?.id!==id || !Array.isArray(chat.messages)) throw new Error('云正文无法识别，本机记录保持不变')
      return chat
    }
  }
}
