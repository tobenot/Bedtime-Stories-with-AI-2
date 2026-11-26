<template>
  <div class="space-picker">
    <div class="space-row">
      <button :aria-pressed="!space" @click="space && $emit('choose',null)">纯本地</button>
      <button :aria-pressed="space?.provider==='self'" @click="toggle('self')">自建同步</button>
      <button :aria-pressed="!!space && space.provider!=='self'" @click="toggle('drive')">OneDrive</button>
      <button v-if="space" class="cloud-status" :aria-label="state.message" :title="state.message" @click="toggle(space?.provider==='self'?'self':'drive')">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6.5 18a4.5 4.5 0 0 1-.8-8.9 6.5 6.5 0 0 1 12.4-.3 4.7 4.7 0 0 1-.5 9.2Z"/><circle v-if="state.slow" class="turn" cx="12" cy="12" r="3" stroke-dasharray="12 7"/></svg><small v-if="state.problem">!</small><small v-else-if="state.waiting && !state.active">·</small>
      </button>
    </div>
    <div v-if="open==='self'" class="space-info"><SelfSpacePanel @choose="emit('choose',$event)" /></div>
    <div v-if="open==='drive'" class="space-info">
      <template v-if="space && space.provider!=='self'"><span>{{ space.label }}</span><p role="status">{{ state.message }}<template v-if="state.active && state.total"> · {{ state.done }}/{{ state.total }}</template><template v-if="state.last && !state.active"> · {{ state.last }}</template></p><button @click="retry">立即同步</button><button @click="login">选择账号</button><button @click="$emit('disconnect')">断开</button></template>
      <template v-else><p>只同步 OneDrive 空间里的对话。本地旧记录不会上传。屏幕锁不会加密网盘正文，API Key 留在本设备。</p><button v-if="known" @click="$emit('choose',known)">进入已连接的空间</button><button v-if="enabled" :disabled="pending" @click="login">{{ known ? '选择其他微软账号' : '连接我的 OneDrive' }}</button><span v-else>本站尚未启用微软登录。纯本地空间照常可用。</span></template>
      <p v-if="error" role="status">{{ error }}</p>
    </div>
  </div>
</template>
<script setup>
import { ref } from 'vue'
import SelfSpacePanel from './SelfSpacePanel.vue'
function toggle(panel){open.value=open.value===panel?'':panel;error.value=''}
import { cloudSpace as space, rememberedSpace } from '../cloud/space.js'
import { configured as enabled,connectAccount } from '../cloud/drive.js'
import { syncState as state,syncNow as retry } from '../cloud/controller.js'
const emit=defineEmits(['choose','disconnect']);const open=ref(false),pending=ref(false),error=ref(''),known=rememberedSpace()
async function login(){if(pending.value)return;pending.value=true;error.value='';try{emit('choose',await connectAccount())}catch(e){error.value=e.errorCode==='user_cancelled'?'已取消登录':e.message||'微软登录未完成'}finally{pending.value=false}}
</script>
<style scoped>
.space-picker{margin:0 0 .65rem}.space-row{display:flex;align-items:center;gap:.35rem}.space-picker button{padding:.26rem .5rem;border-radius:.4rem;font-size:.8rem;color:inherit}.space-row button[aria-pressed=true]{background:var(--el-fill-color);font-weight:600}.cloud-status{position:relative;margin-left:auto}.cloud-status svg{fill:none;stroke:currentColor;stroke-width:1.5}.cloud-status small{position:absolute;right:0;top:0}.turn{transform-origin:12px 12px;animation:cloud-turn 1.8s linear infinite}.space-info{color:var(--el-text-color-secondary);font-size:.78rem;padding:.4rem;overflow-wrap:anywhere}.space-info button{text-decoration:underline}.space-info p{margin:.3rem 0}@keyframes cloud-turn{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.turn{animation:none}}
</style>
