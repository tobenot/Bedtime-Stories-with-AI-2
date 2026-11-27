import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {IDBFactory} from 'fake-indexeddb'
import {parsePair,beginPair,finishPair,inviteDevice,pendingDevice,approveDevice,revokeDevice,verifyDevice,binding,rememberDevice,readDevice,selfDrive} from '../src/cloud/selfSync.js'
import {synchronize} from '../src/cloud/synchronize.js'
const dir=mkdtempSync(join(tmpdir(),'bedtime-sync-test-')),file=new URL('../self-hosted-sync/server.mjs',import.meta.url).pathname
const env={...process.env,SYNC_PORT:'0',SYNC_BIND:'127.0.0.1',SYNC_DATA:dir,WEB_ORIGIN:'https://ai.tobenot.top'}
globalThis.location={origin:env.WEB_ORIGIN};globalThis.dispatchEvent=()=>true
const server=spawn(process.execPath,[file],{env,stdio:['ignore','pipe','inherit']})
try{
  const [line]=await once(server.stdout,'data'),endpoint='http://127.0.0.1:'+Number(String(line).trim().split(' ').at(-1));const issue=()=>parsePair(execFileSync(process.execPath,[file,'pair',endpoint],{env,stdio:['ignore','pipe','ignore']}).toString().trim())
  assert.equal((await fetch(endpoint+'/v1/health')).status,200)
  for(const [origin,status] of [[env.WEB_ORIGIN,204],['https://unrelated.invalid',403]])assert.equal((await fetch(endpoint+'/v1/claim',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST'}})).status,status)
  assert.throws(issue)
  const approve=request=>execFileSync(process.execPath,[file,'approve-setup',endpoint,request],{env,stdio:['ignore','pipe','ignore']}).toString().trim()
  const ownerStorage=globalThis.indexedDB=new IDBFactory()
  const owner=await import('../src/cloud/selfSync.js?setup-owner')
  const [request,repeatedRequest]=await Promise.all([owner.prepareSetup(),owner.prepareSetup()])
  assert.equal(request,repeatedRequest)
  assert.equal(await owner.hasSetupRequest(),true)
  const publicFields=JSON.parse(Buffer.from(request,'base64url').toString())
  assert.deepEqual(Object.keys(publicFields).sort(),['fingerprint','pub','v'])
  await assert.rejects(()=>owner.connectSetup(endpoint,'电脑'),e=>e.status===410)
  const returnLink=approve(request)
  assert.equal(returnLink,env.WEB_ORIGIN+'/#bs2-setup='+encodeURIComponent(endpoint))
  assert.equal(owner.parseSetupLink(returnLink),endpoint)
  assert.throws(()=>owner.parseSetupLink('https://unrelated.invalid'+new URL(returnLink).hash))
  globalThis.indexedDB=new IDBFactory()
  const other=await import('../src/cloud/selfSync.js?setup-other-browser')
  await assert.rejects(()=>other.connectSetup(endpoint,'其他浏览器'),/最初复制部署说明/)
  assert.notEqual(await other.prepareSetup(),request)
  await assert.rejects(()=>other.connectSetup(endpoint,'其他浏览器'),e=>e.status===410)

  const unauth=await fetch(endpoint+'/v1/bootstrap',{method:'POST',headers:{Origin:env.WEB_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({pub:publicFields.pub,authHash:'a'.repeat(64),name:'其他人',signature:'A'.repeat(86)})})
  assert.equal(unauth.status,403)
  const requestFetch=globalThis.fetch
  globalThis.fetch=(_url,options)=>requestFetch(endpoint+'/v1/bootstrap',options)
  try { await assert.rejects(()=>owner.connectSetup('https://another-server.invalid','电脑'),e=>e.status===403) }
  finally { globalThis.fetch=requestFetch }
  const fixture=new DatabaseSync(join(dir,'space.sqlite'));fixture.exec('UPDATE bootstrap SET expires=0');fixture.close()
  await assert.rejects(()=>owner.connectSetup(endpoint,'电脑'),e=>e.status===410)
  assert.equal(approve(request),returnLink)
  globalThis.indexedDB=ownerStorage
  const reopened=await import('../src/cloud/selfSync.js?setup-reopened')
  assert.equal(await reopened.prepareSetup(),request)
  const a=await reopened.connectSetup(reopened.parseSetupLink(returnLink),'电脑')
  await verifyDevice(a)
  assert.deepEqual(await owner.connectSetup(endpoint,'电脑'),a)
  assert.throws(()=>approve(request))
  await owner.clearSetupRequest()
  assert.equal(await owner.hasSetupRequest(),false)
  const invitation=await inviteDevice(a),pairRequest=parsePair(invitation.link),pending=await beginPair(pairRequest,'手机');assert.equal(await finishPair(pending),null)
  const received=await pendingDevice(a,invitation.v);assert.equal(received.code,pending.code);await approveDevice(a,invitation.v,pending.code);const b=await finishPair(pending);await verifyDevice(b);assert.equal(a.material,b.material);assert.notEqual(a.token,b.token);await assert.rejects(()=>finishPair(pending),e=>e.status===410)
  globalThis.indexedDB=new IDBFactory();await rememberDevice(b);assert.deepEqual(await readDevice(binding(b)),b)
  globalThis.sessionStorage={getItem:()=>JSON.stringify(binding(a))};const makeCache=async(label)=>{globalThis.indexedDB=new IDBFactory();const c=await import('../src/cloud/cache.js?device='+label);await c.records();return c}
  const ca=await makeCache('a'),cb=await makeCache('b'),da=await selfDrive(a),db=await selfDrive(b)
  const sync=async(d,c)=>{for(let i=0;i<5;i++)if(!(await synchronize(d,c)).again)return;throw Error('未收敛')}
  const view=async c=>JSON.parse((await c.cloudStorage.loadChatStorageData()).savedHistory),save=(c,chat)=>c.cloudStorage.saveHot([chat],chat.id,[])
  const chat={id:'chat-test',title:'night-private-marker',messages:[{content:'private-first-message'}]};await save(ca,chat);await sync(da,ca);await sync(db,cb);assert.deepEqual((await view(cb))[0],chat)
  chat.messages.push({content:'phone-private-reply'});await save(cb,chat);await sync(db,cb);await sync(da,ca);assert.deepEqual((await view(ca))[0],chat)
  await view(cb);await save(ca,{...chat,title:'offline-a'});await save(cb,{...chat,title:'offline-b'});await sync(da,ca);await sync(db,cb);await sync(da,ca);assert.equal((await view(ca)).length,2);assert.equal((await view(cb)).length,2)
  await cb.cloudStorage.archiveChatStorageData(chat,[],null);await sync(db,cb);await sync(da,ca);assert.equal((await ca.cloudStorage.getAllArchivedChats()).length,1);await ca.cloudStorage.deleteArchivedChatStorageData(chat.id);await sync(da,ca);await sync(db,cb);assert.equal((await cb.cloudStorage.getAllArchivedChats()).length,0)
  for(const f of readdirSync(dir)){const bytes=readFileSync(join(dir,f));for(const privateValue of [a.token,b.token,a.material,chat.title,...chat.messages.map(m=>m.content)])assert.equal(bytes.includes(Buffer.from(privateValue)),false)}
  const recovery=issue();assert.equal(recovery.kind,'recover');await assert.rejects(()=>beginPair(recovery,'恢复','X'.repeat(43)),e=>e.status===403);const recovered=await beginPair(recovery,'恢复',a.material);await verifyDevice(recovered)
  await revokeDevice(a,b.device);await assert.rejects(()=>db.list(),e=>e.status===401)
  console.log('PASS: browser-bound bootstrap, non-secret return link, separate browser rejection, expiry, safe retry, encrypted bidirectional continuation, invitation, conflicts, archive/delete, recovery and revocation')
}finally{server.kill();await once(server,'exit');rmSync(dir,{recursive:true,force:true})}
