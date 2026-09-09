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

app.use(ElementPlus).mount('#app') 