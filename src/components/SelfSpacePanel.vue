<template>
  <section class="self-panel" :class="{onboarding:pairLink}">
    <template v-if="pairLink==='#bs2-setup'">
      <h3>让 AI 部署并连接这台设备</h3>
      <p>把说明发给能管理你服务器的 AI。等它部署并批准申请后，用这个浏览器打开它回给你的链接。说明和返回链接都不含密钥。</p>
      <button :disabled="!setupInstructions || busy" @click="act(deploy)">复制部署和开通说明</button>
      <textarea v-if="manual" readonly :value="manual" aria-label="部署和开通说明，请选中复制" />
      <button @click="cancel">返回</button>
    </template>
    <template v-else-if="setupLink">
      <h3>连接自己的同步空间</h3>
      <p v-if="setupServer">请核对自己的服务器：<strong>{{ setupServer }}</strong></p>
      <template v-if="setupReady">
        <label>本设备名称<input v-model.trim="name" maxlength="64" /></label>
        <button :disabled="busy || !name" @click="act(claimSetup)">确认并连接</button>
      </template>
      <button v-else-if="alreadyConnected" @click="chooseSetup(known)">进入已配对的空间</button>
      <button @click="cancel">返回</button>
    </template>
    <template v-else-if="pairLink || entering">
      <h3>连接自己的同步空间</h3>
      <template v-if="!invitation"><label>一次性配对链接<input type="password" autocomplete="off" v-model="input" /></label><button :disabled="busy" @click="act(inspect)">检查链接</button></template>
      <template v-else>
        <p>请核对自己的服务器：<strong>{{ invitation.server }}</strong></p>
        <label v-if="!waiting">本设备名称<input v-model.trim="name" maxlength="64" /></label>
        <label v-if="invitation.kind==='recover'">空间恢复密钥<input type="password" autocomplete="off" v-model.trim="recovery" /></label>
        <p v-if="invitation.kind==='init'">密钥由此浏览器生成。只同步自建空间里的对话，纯本地历史与模型密钥不会上传。</p>
        <p v-if="waiting">请在原设备确认配对码 <strong>{{ waiting.code }}</strong>，此页会自动连接。</p>
        <button v-else :disabled="busy || !name" @click="act(claim)">确认并连接</button>
      </template>
      <button @click="cancel">返回</button>
    </template>
    <template v-else-if="space?.provider==='self'">
      <span>{{ space.label }}</span>
      <p role="status">{{ state.message }}<template v-if="state.active && state.total"> · {{ state.done }}/{{ state.total }}</template><template v-if="state.last && !state.active"> · {{ state.last }}</template></p>
      <button @click="syncNow">立即同步</button><button :disabled="busy" @click="act(startInvite)">添加设备</button><button :disabled="busy" @click="act(showDevices)">管理设备</button>
      <div v-if="share"><p>请用新设备扫码，或私下发送一次性链接。五分钟有效。</p><img v-if="qr" :src="qr" alt="添加设备的配对二维码" /><button @click="act(()=>copy(share.link,'已复制配对链接'))">复制配对链接</button>
        <p v-if="candidate?.code">新设备「{{ candidate.name }}」显示的配对码是 <b>{{ candidate.code }}</b> 吗？</p><button v-if="candidate?.code" :disabled="busy" @click="act(approve)">号码一致，允许连接</button><button @click="stopShare">收起</button>
      </div>
      <div v-if="devices"><p v-for="d in devices" :key="d.id">{{ d.name }} <span v-if="d.id===device?.device">（本机）</span><button v-else :disabled="busy" @click="act(()=>revoke(d))">撤销</button></p>
        <button @click="act(copyRecovery)">复制恢复密钥</button><p>请另存到密码管理器。所有设备都丢失时，需要它解密。</p></div>
    </template>
    <template v-else>
      <p>把云对话加密存到自己的服务器。纯本地的对话不会上传。</p>
      <button v-if="known" @click="emit('choose',known)">进入已配对的空间</button>
      <button @click="openSetupPage">让 AI 部署并连接这台设备</button><button @click="openPairPage">连接已有空间</button>
    </template>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>
<script setup>
import {ref,shallowRef,onBeforeUnmount,onMounted} from 'vue'
import qrCode from 'qrcode-generator'
import {cloudSpace as space,knownSelf} from '../cloud/space.js'
import {syncState as state,syncNow} from '../cloud/controller.js'
import {parsePair,beginPair,finishPair,binding,rememberDevice,readDevice,stagedRecovery,verifyDevice,inviteDevice,pendingDevice,approveDevice,listDevices,revokeDevice,parseSetupLink,prepareSetup,hasSetupRequest,connectSetup,clearSetupRequest} from '../cloud/selfSync.js'
const props=defineProps({pairLink:String}),emit=defineEmits(['choose'])
const known=knownSelf(),entering=ref(false),input=ref(''),invitation=shallowRef(null),name=ref('我的设备'),recovery=ref(''),waiting=shallowRef(null),device=shallowRef(null),devices=ref(null),busy=ref(false),message=ref(''),manual=ref(''),qr=ref(''),share=shallowRef(null),candidate=ref(null)
const setupLink=props.pairLink?.startsWith('#bs2-setup='),setupInstructions=ref(''),setupServer=ref(''),setupReady=ref(false),alreadyConnected=ref(false)
const guide='https://github.com/tobenot/Bedtime-Stories-with-AI-2/blob/65e0a795c1b03860f82a08bd69fcfdb55938dbd1/self-hosted-sync/README.md'
let timer,disposed=false,generation=0
function stop(){clearTimeout(timer);generation++}
function poll(fn){stop();const epoch=generation;const tick=async()=>{if(disposed||epoch!==generation)return;try{await fn()}catch(e){if(epoch===generation){message.value=e.message;stop()}}if(!disposed&&epoch===generation)timer=setTimeout(tick,1600)};timer=setTimeout(tick,500)}
onBeforeUnmount(()=>{disposed=true;stop()})
async function act(fn){if(busy.value)return;busy.value=true;message.value='';try{await fn()}catch(e){message.value=e.message||'操作失败，请重试'}finally{busy.value=false}}
async function inspect(){invitation.value=parsePair(input.value);input.value='';if(invitation.value.kind==='recover')recovery.value=await stagedRecovery(invitation.value.server)||''}
onMounted(()=>{
  if(!props.pairLink)return
  localStorage.setItem('bs2_private_sync_enabled','1')
  if(props.pairLink==='#bs2-setup'){
    act(async()=>{setupInstructions.value=`请按 ${guide} 部署 Bedtime 私人同步，复用已有实例和原数据。新开公网端口前先让我确认。通过外网验收后，以服务账号和原数据目录运行 approve-setup，使用下方浏览器开通申请和实际 HTTPS 地址。把命令输出的普通开通链接发给我。这个流程不用生成旧版一次性配对链接，也不需要我的密钥。\n\n浏览器开通申请：${await prepareSetup()}`})
    return
  }
  if(setupLink){act(async()=>{
    setupServer.value=parseSetupLink(props.pairLink)
    alreadyConnected.value=known?.account===setupServer.value&&!!await readDevice(known)
    if(alreadyConnected.value)return
    setupReady.value=await hasSetupRequest()
    if(!setupReady.value)throw Error('请用最初复制部署说明的浏览器打开此链接')
  });return}
  if(props.pairLink==='#bs2-connect'){entering.value=true;return}
  input.value=props.pairLink;act(inspect)
})
function openSetupPage(){location.hash='bs2-setup';location.reload()}
function openPairPage(){location.hash='bs2-connect';location.reload()}
function cancel(){stop();waiting.value=null;invitation.value=null;input.value='';recovery.value='';message.value='';entering.value=false;if(props.pairLink)location.replace(location.pathname)}
async function complete(d){stop();await rememberDevice(d);await verifyDevice(d);return binding(d)}
function chooseSetup(target){history.replaceState(null,'',location.pathname+location.search);emit('choose',target)}
async function claimSetup(){
  const target=await complete(await connectSetup(setupServer.value,name.value))
  localStorage.setItem('bs2_known_self_space',JSON.stringify(target))
  await clearSetupRequest()
  chooseSetup(target)
}
async function claim(){const p=await beginPair(invitation.value,name.value,recovery.value);recovery.value='';if(!p.v)return emit('choose',await complete(p));waiting.value=p;poll(async()=>{const d=await finishPair(p);if(d&&!disposed)emit('choose',await complete(d))})}
async function current(){return device.value ||= await readDevice(space)}
async function copy(s,ok){await navigator.clipboard.writeText(s);message.value=ok}
async function deploy(){try{await copy(setupInstructions.value,'已复制。把说明发给能管理你服务器的 AI。')}catch{manual.value=setupInstructions.value;message.value='请选中下面的说明并复制。'}}
function stopShare(){stop();share.value=null;candidate.value=null;qr.value=''}
async function startInvite(){stopShare();const d=await current(),i=await inviteDevice(d);share.value=i;const q=qrCode(0,'M');q.addData(i.link);q.make();qr.value=q.createDataURL(3,12);poll(async()=>{candidate.value=await pendingDevice(d,i.v)})}
async function approve(){await approveDevice(await current(),share.value.v,candidate.value.code);stopShare();message.value='已确认，请在新设备继续。'}
async function showDevices(){devices.value=(await listDevices(await current())).devices}
async function revoke(d){if(!window.confirm('撤销「'+d.name+'」之后的同步访问？已下载的内容仍在该设备。'))return;await revokeDevice(await current(),d.id);await showDevices()}
async function copyRecovery(){await copy((await current()).material,'恢复密钥已复制，请保存到自己的密码管理器，不要发给 AI。')}
</script>
<style scoped>
.self-panel{overflow-wrap:anywhere}.self-panel.onboarding{margin:8vh auto;padding:1.5rem;max-width:28rem;color:var(--el-text-color-primary);background:var(--el-bg-color)}.self-panel h3{font-size:1rem;font-weight:600}.self-panel p{margin:.35rem 0}.self-panel button{font-size:inherit;color:inherit;text-decoration:underline;padding:.3rem .45rem}.self-panel label{display:block;margin:.6rem 0}.self-panel input,.self-panel textarea{display:block;width:100%;padding:.35rem;border:1px solid var(--el-border-color);background:var(--el-bg-color);color:inherit;border-radius:.35rem}.self-panel img{max-width:100%;width:11rem;margin:.4rem auto}.self-panel button:disabled{opacity:.55}
</style>
