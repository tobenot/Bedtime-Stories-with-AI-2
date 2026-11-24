const selectionKey = 'bs2_selected_drive_space'

function readSelection() {
  try {
    const value = JSON.parse(globalThis.sessionStorage?.getItem(selectionKey) || 'null')
    return value?.account && value?.drive && value?.root ? Object.freeze(value) : null
  } catch { return null }
}

export const cloudSpace = readSelection()
export const spaceSuffix = cloudSpace ? `:${encodeURIComponent(cloudSpace.account)}:${encodeURIComponent(cloudSpace.drive)}` : ''
export function rememberedSpace(){try{return JSON.parse(localStorage.getItem('bs2_known_drive_space')||'null')}catch{return null}}
export function forgetSpace(){localStorage.removeItem('bs2_known_drive_space')}
export function selectSpace(value) {
  if(value)localStorage.setItem('bs2_known_drive_space',JSON.stringify(value))
  if (value) sessionStorage.setItem(selectionKey, JSON.stringify(value))
  else sessionStorage.removeItem(selectionKey)
  location.reload()
}
