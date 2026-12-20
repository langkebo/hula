import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import type { Ref } from 'vue'

/** 白名单窗口（锁屏时不隐藏的窗口） */
const whitelistWindows = ['home', 'tray', 'capture', 'checkupdate', 'notify']

/** 隐藏其他窗口 */
export const hideOtherWindows = async (hiddenWindows: Ref<string[]>) => {
  const allWindows = await WebviewWindow.getAll()
  const windowsToHide = allWindows.filter(
    (window) => !whitelistWindows.includes(window.label) && window.label !== 'lockScreen'
  )

  for (const window of windowsToHide) {
    await window.hide()
    hiddenWindows.value.push(window.label)
  }
}

/** 显示之前隐藏的窗口 */
export const showHiddenWindows = async (hiddenWindows: Ref<string[]>) => {
  for (const windowLabel of hiddenWindows.value) {
    const window = await WebviewWindow.getByLabel(windowLabel)
    if (window) {
      await window.show()
    }
  }
  hiddenWindows.value = []
}
