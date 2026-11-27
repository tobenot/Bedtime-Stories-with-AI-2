import { createApp } from 'vue'
import AppCore from './AppCore.vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css' // Element Plus 暗色变量（html.dark 生效）
import './index.css' // Tailwind CSS 样式

import { initTheme } from './utils/theme.js'
import { noAutofillDirective } from './utils/noAutofillDirective.js'
import { initPwaUpdate } from './utils/pwaUpdate.js'

// 公开产品介绍只作为首屏渐进增强与无 JS fallback；应用挂载前移除，避免与真实 UI 重复。
document.getElementById('seo-fallback')?.remove()

// 挂载前应用主题，避免暗色模式下首屏闪烁
initTheme()

// 注册 PWA 更新监听（检测到新版本时由 UI 弹出「点击刷新」）
initPwaUpdate()

const app = createApp(AppCore)
app.directive('no-autofill', noAutofillDirective)

import { cloudSpace, spaceSuffix, selectSpace } from './cloud/space.js'

function showOtherTab(message){
  const root=document.getElementById('app');const note=document.createElement('p');note.textContent=message;
  const local=document.createElement('button');local.textContent='打开纯本地空间';local.onclick=()=>selectSpace(null);
  const retry=document.createElement('button');retry.textContent='重试';retry.onclick=()=>location.reload();root.replaceChildren(note,local,retry)
}
function mount(){app.use(ElementPlus).mount('#app')}
const setupRoute=hash=>hash==='#bs2-setup'||hash.startsWith('#bs2-setup=')
window.addEventListener('hashchange',()=>{if(location.hash.startsWith('#bs2-setup='))location.reload()})
if(location.hash.startsWith('#bs2-pair=') || location.hash==='#bs2-connect' || setupRoute(location.hash)){
  const hash=location.hash,link=hash.startsWith('#bs2-pair=')?location.href:hash
  if(!setupRoute(hash))history.replaceState(null,'',location.pathname+location.search)
  import('./components/SelfSpacePanel.vue').then(({default:Panel})=>createApp(Panel,{pairLink:link,onChoose:selectSpace}).mount('#app'))
} else if(!cloudSpace)mount()
else if(!navigator.locks)showOtherTab('当前浏览器缺少安全同步所需的标签页锁，请使用新版浏览器。')
else navigator.locks.request('bs2-cloud-editor'+spaceSuffix,{ifAvailable:true},async lock=>{
  if(!lock){showOtherTab('此同步空间已在另一个标签页打开。关闭它后可在这里继续。');return}
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});mount();await new Promise(resolve=>window.addEventListener('pagehide',resolve,{once:true}));
}).catch(()=>showOtherTab('云空间暂时无法打开，请重试。'))
