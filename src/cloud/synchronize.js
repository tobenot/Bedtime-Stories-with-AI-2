export async function synchronize(drive,store,handlers={}) {
  const heads=await drive.list()
  let changed=false
  const metas=await store.records()
  const byId=new Map(metas.map(m=>[m.id,m]))
  const ids=new Set([...heads.keys(),...metas.map(m=>m.id)])
  let done=0
  for(const id of ids){
    if(handlers.paused?.())return {changed,again:true}
    const snapshot=byId.get(id)
    if(heads.get(id)?.op && snapshot?.base===heads.get(id).op && snapshot?.op===snapshot?.base){handlers.progress?.(++done,ids.size);continue}
    const {meta,chat}=await store.loadRevision(id)
    let head=heads.get(id)
    if(!head && meta?.base)throw Error('云端版本入口缺失，本机对话已保留')
    if(!head && meta)head=await drive.create(id)
    if(head?.op && head.op===meta?.op && meta.base!==head.op){await store.acknowledge(id,head.op)}
    else if(head?.op && head.op!==meta?.base){
      const body=await drive.download(id,head)
      if(handlers.paused?.())return {changed,again:true}
      changed=(await store.receive(id,head,body))||changed
      if(changed)await handlers.received?.()
    } else if(meta && meta.op!==meta.base){
      const published=await drive.publish({...meta,chat},head)
      await store.acknowledge(id,published.op)
    }
    handlers.progress?.(++done,ids.size)
  }
  return {changed,again:(await store.records()).some(m=>m.base!==m.op)}
}
