import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

process.umask(0o077)
const dir = process.env.SYNC_DATA || './data'
mkdirSync(dir, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(join(dir, 'space.sqlite'))
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS space(id TEXT PRIMARY KEY, fingerprint TEXT);
 CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, auth TEXT UNIQUE, name TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tickets(hash TEXT PRIMARY KEY, kind TEXT, owner TEXT, expires INTEGER, pending TEXT, name TEXT, code TEXT, envelope TEXT);
 CREATE TABLE IF NOT EXISTS probes(device TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS docs(id TEXT PRIMARY KEY, op TEXT NOT NULL, zone TEXT NOT NULL, body TEXT NOT NULL);`)
const stmt = sql => db.prepare(sql)
if (!stmt('SELECT id FROM space').get()) stmt('INSERT INTO space VALUES(?,NULL)').run(randomUUID())
const info = () => stmt('SELECT * FROM space').get()
const secret = () => randomBytes(32).toString('base64url')
const hash = s => createHash('sha256').update(s).digest('hex')
const origin = new URL(process.env.WEB_ORIGIN || 'https://ai.tobenot.top').origin
const expires = () => Date.now() + 5 * 60000
function issue(kind, owner = null) {
  const ticket = secret()
  stmt('DELETE FROM tickets WHERE expires < ? OR (kind=? AND owner IS ?)').run(Date.now(), kind, owner)
  stmt('INSERT INTO tickets(hash,kind,owner,expires) VALUES(?,?,?,?)').run(hash(ticket),kind,owner,expires())
  return ticket
}
function fail(status, message) { throw Object.assign(Error(message), { status }) }
function text(value, limit, re) {
  if (typeof value !== 'string' || !value.length || value.length > limit || (re && !re.test(value))) fail(400,'输入格式不正确')
  return value
}
const opaque = value => text(value,43,/^[a-zA-Z0-9_-]{43}$/)
const fingerprint = value => text(value,64,/^[a-f0-9]{64}$/)
function activeTicket(value) {
  const t = stmt('SELECT * FROM tickets WHERE hash=? AND expires>?').get(hash(opaque(value)),Date.now())
  if (!t) fail(410,'配对已结束，请重新生成入口')
  return t
}
function transact(fn) {
  db.exec('BEGIN IMMEDIATE'); try { const result=fn(); db.exec('COMMIT'); return result } catch(e) { db.exec('ROLLBACK'); throw e }
}
function handle(path,b,authorization) {
  const auth = authorization?.startsWith('Bearer ') ? hash(opaque(authorization.slice(7))) : null
  if (path === '/v1/claim') {
    const t=activeTicket(b.ticket), name=text(b.name,64), authHash=fingerprint(b.authHash), s=info()
    if (t.kind==='join') {
      if (t.pending && t.pending!==authHash) fail(409,'此入口已有待确认设备')
      const code=hash(authHash).slice(0,8)
      stmt('UPDATE tickets SET pending=?, name=?, code=? WHERE hash=?').run(authHash,name,code,t.hash)
      return {id:s.id, code}
    }
    const fp=fingerprint(b.fingerprint)
    if (s.fingerprint && fp!==s.fingerprint) fail(403,'恢复密钥与现有空间不匹配')
    const device=randomUUID()
    stmt('UPDATE space SET fingerprint=?').run(fp)
    stmt('INSERT INTO devices VALUES(?,?,?)').run(device,authHash,name)
    stmt('DELETE FROM tickets WHERE hash=?').run(t.hash)
    return {id:s.id,device}
  }
  if(path==='/v1/finish') {
    const t=activeTicket(b.ticket)
    if(t.kind!=='join' || !auth || t.pending!==auth) fail(403,'设备不匹配')
    if(!t.envelope) return {waiting:true}
    const device=randomUUID()
    stmt('INSERT INTO devices VALUES(?,?,?)').run(device,auth,t.name)
    stmt('DELETE FROM tickets WHERE hash=?').run(t.hash)
    return {id:info().id,device,envelope:t.envelope,fingerprint:info().fingerprint}
  }
  const me=auth && stmt('SELECT id FROM devices WHERE auth=?').get(auth)
  if(!me) fail(401,'设备已失效，请重新配对')
  if(path==='/v1/invite') return {ticket:issue('join',me.id)}
  if(path==='/v1/pending' || path==='/v1/approve') {
    const t=activeTicket(b.ticket)
    if(t.owner!==me.id || t.kind!=='join') fail(403,'仅发起设备可确认')
    if(path==='/v1/pending') return {code:t.code,name:t.name}
    if(!t.code || b.code!==t.code) fail(409,'请核对新设备的配对码')
    stmt('UPDATE tickets SET envelope=? WHERE hash=?').run(text(b.envelope,512),t.hash)
    return {ok:true}
  }
  if(path==='/v1/devices') return {devices:stmt('SELECT id,name FROM devices ORDER BY rowid').all()}
  if(path==='/v1/revoke') {
    if(b.id===me.id) fail(400,'请从另一台设备撤销本机')
    stmt('DELETE FROM tickets WHERE owner=?').run(text(b.id,64));stmt('DELETE FROM devices WHERE id=?').run(b.id);return {ok:true}
  }
  if(path==='/v1/heads') return {heads:stmt('SELECT id,op,zone FROM docs WHERE id>? ORDER BY id LIMIT 256').all(typeof b.after==='string'?b.after:'')}
  if(path==='/v1/probe-write'){stmt('INSERT OR REPLACE INTO probes VALUES(?,?)').run(me.id,text(b.cipher,1024));return {ok:true}}
  if(path==='/v1/probe-read'){const r=stmt('SELECT body FROM probes WHERE device=?').get(me.id);stmt('DELETE FROM probes WHERE device=?').run(me.id);return {echo:r?.body,id:info().id,fingerprint:info().fingerprint}}
  const id=text(b.id,256), op=text(b.op,64,/^[\w-]+$/)
  if(path==='/v1/read') {
    const r=stmt('SELECT body FROM docs WHERE id=? AND op=?').get(id,op);if(!r)fail(409,'版本变化，重新同步');return r
  }
  if(path==='/v1/write') {
    const prev=stmt('SELECT op FROM docs WHERE id=?').get(id)?.op || null
    if(prev!==b.base)fail(412,'已有其他设备续写')
    if(!['hot','cold','deleted'].includes(b.zone))fail(400,'无效的空间分区')
    stmt('INSERT INTO docs VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET op=excluded.op,zone=excluded.zone,body=excluded.body').run(id,op,b.zone,text(b.body,32*1024*1024))
    return {op}
  }
  fail(404,'未知接口')
}
if(process.argv[2]==='pair') {
  const endpoint=new URL(process.argv[3]);if(endpoint.origin!==process.argv[3] || (endpoint.protocol!=='https:' && endpoint.hostname!=='127.0.0.1'))throw Error('提供同步 HTTPS 源，不含路径或尾部斜线')
  const result=transact(()=>{const kind=info().fingerprint?'recover':'init';return {kind,ticket:issue(kind)}})
  console.log(`${origin}/#bs2-pair=${Buffer.from(JSON.stringify({v:1,server:endpoint.origin,...result})).toString('base64url')}`)
} else {
  const server=createServer({requestTimeout:30000,headersTimeout:15000},async(req,res)=>{
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
    try {
      const site=req.headers.origin
      if(site && site!==origin)fail(403,'未允许该站点')
      if(site){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin')}
      if(req.method==='OPTIONS'){res.setHeader('Access-Control-Allow-Methods','POST, GET, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.writeHead(204);res.end();return}
      if(req.method==='GET'&&req.url==='/v1/health')return send(200,{service:'bedtime-sync',version:1})
      if(req.method!=='POST' || req.headers['content-type']!=='application/json')fail(415,'仅接收 JSON')
      const limit=req.url==='/v1/write'?33*1024*1024:8192
      if(req.url==='/v1/write' && !stmt('SELECT 1 FROM devices WHERE auth=?').get(hash((req.headers.authorization||'').replace(/^Bearer /,''))))fail(401,'设备未授权')
      if(Number(req.headers['content-length'])>limit)fail(413,'单条对话过大')
      let size=0;const chunks=[];for await(const part of req){size+=part.length;if(size>limit)fail(413,'请求过大');chunks.push(part)}
      let b;try{b=JSON.parse(Buffer.concat(chunks).toString())}catch{fail(400,'无效 JSON')}
      if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'无效请求')
      send(200,transact(()=>handle(req.url,b,req.headers.authorization)))
    }catch(e){send(e.status||500,{error:e.status?e.message:'服务暂不可用，请检查存储'})}
  })
  server.listen(Number(process.env.SYNC_PORT||7341),process.env.SYNC_BIND||'127.0.0.1',()=>console.log('Bedtime Sync v1 listening',server.address().port))
}
