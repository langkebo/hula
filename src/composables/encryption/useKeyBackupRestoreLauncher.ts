import { readonly, ref } from 'vue'

/**
 * 密钥备份恢复对话框启动器（模块级单例）。
 *
 * 背景：无法解密的消息卡片（`DecryptionFailureCard`）需要被唤起「从密钥备份恢复」，
 * 而卡片按消息条渲染，逐条挂载对话框会实例爆炸。因此对话框只在会话容器
 * （`ChatMain.vue`，桌面/移动共用的唯一实例）挂载一次，由本模块承载共享开关状态。
 */
const visible = ref(false)

/** 打开密钥备份恢复对话框 */
export function openKeyBackupRestore(): void {
  visible.value = true
}

/** 关闭密钥备份恢复对话框 */
export function closeKeyBackupRestore(): void {
  visible.value = false
}

/** 仅测试使用：把单例状态归零，防止用例间串扰 */
export function resetKeyBackupRestoreLauncher(): void {
  closeKeyBackupRestore()
}

export function useKeyBackupRestoreLauncher() {
  return {
    visible: readonly(visible),
    open: openKeyBackupRestore,
    close: closeKeyBackupRestore
  }
}
