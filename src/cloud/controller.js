import { reactive } from 'vue'
import { cloudSpace } from './space.js'
import { selfDrive, readDevice } from './selfSync.js'
import { openDrive } from './drive.js'
import * as store from './cache.js'
import { synchronize } from './synchronize.js'

export const syncState=reactive({active:false,slow:false,done:0,total:0,message:'尚未同步',problem:false,waiting:false,last:null})
let wake=()=>{}
export const syncNow=()=>wake(0)
export function startSync(vm){
  if(!cloudSpace)return
  let timer,active=false,again=false,retryAt=0
  const paused=()=>!!(vm.isBootLoading||vm.$refs.currentMode?.isLoading||vm._chatSaveTimer||document.hidden)
  function queue(delay=1400){clearTimeout(timer);timer=setTimeout(run,Math.max(delay,retryAt-Date.now()))}
  wake=queue
  async function run(){
    if(active){again=true;return}
    if(!navigator.onLine){syncState.message='已保存在此设备，联网后同步';syncState.waiting=true;return}
    if(document.hidden)return
    if(paused()){queue(1600);return}
    active=true;again=false;Object.assign(syncState,{active:true,problem:false,done:0,total:0,message:'正在检查云空间'})
    const slow=setTimeout(()=>{syncState.slow=true},1000)
    try{
      await vm._chatStorageQueue
      if(vm._refreshCloudPending)await vm.refreshCloudView()
      const result=await synchronize(cloudSpace.provider==='self'?await selfDrive(await readDevice(cloudSpace)):await openDrive(),store,{paused,progress:(done,total)=>Object.assign(syncState,{done,total}),received:()=>vm.refreshCloudView()})
      again=again||result.again
      if(!again){syncState.last=new Date().toLocaleTimeString();syncState.message='已同步';syncState.waiting=false}
    }catch(e){
      if(e.status===412||e.status===409){again=true;retryAt=Date.now()+2000}
      else{syncState.message=e.message||'网络暂不可用';syncState.problem=!!(e.status===401||e.status===403||e.status===507||/登录|版本|缺失|未能识别/.test(syncState.message));syncState.waiting=true;retryAt=Date.now()+Math.max(e.retryAfter||10,1)*1000}
    }finally{active=false;clearTimeout(slow);syncState.active=false;syncState.slow=false;if(!syncState.problem)queue(again?800:60000)}
  }
  window.addEventListener('bs2-cloud-dirty',()=>{syncState.waiting=true;queue()});window.addEventListener('online',syncNow);window.addEventListener('offline',syncNow);window.addEventListener('focus',syncNow);document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncNow()});queue(0)
}
