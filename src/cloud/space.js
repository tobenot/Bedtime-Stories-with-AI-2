const selectionKey = 'bs2_selected_drive_space'

function readSelection() {
  try {
    const picked = globalThis.sessionStorage?.getItem(selectionKey) ?? globalThis.localStorage?.getItem('bs2_last_self_space')
    const value = JSON.parse(picked || 'null')
    return value?.account && value?.drive && value?.root ? Object.freeze(value) : null
  } catch { return null }
}

export const cloudSpace = readSelection()
export const spaceSuffix = cloudSpace ? `:${encodeURIComponent(cloudSpace.account)}:${encodeURIComponent(cloudSpace.drive)}` : ''
export function rememberedSpace(){try{return JSON.parse(localStorage.getItem('bs2_known_drive_space')||'null')}catch{return null}}
export function knownSelf(){try{return JSON.parse(localStorage.getItem('bs2_known_self_space')||'null')}catch{return null}}
export function forgetSpace(){localStorage.removeItem(cloudSpace?.provider==='self'?'bs2_known_self_space':'bs2_known_drive_space')}
export function selectSpace(value) {
  if(value)localStorage.setItem(value.provider==='self'?'bs2_known_self_space':'bs2_known_drive_space',JSON.stringify(value))
  if(value?.provider==='self')localStorage.setItem('bs2_last_self_space',JSON.stringify(value));else localStorage.removeItem('bs2_last_self_space')
  if (value) sessionStorage.setItem(selectionKey, JSON.stringify(value))
  else sessionStorage.setItem(selectionKey,'null')
  location.reload()
}
