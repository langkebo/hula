import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import type { MessageApi } from 'naive-ui'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('NaiveProvider')

const mutedMessageWindowLabels = new Set(['tray', 'notify', 'capture', 'update', 'checkupdate'])

const createMutedMessageApi = (): MessageApi => {
  const api = {
    info: () => {},
    success: () => {},
    warning: () => {},
    error: () => {},
    loading: () => ({
      destroy: () => {},
      type: 'loading'
    }),
    create: () => ({
      destroy: () => {},
      type: 'info'
    }),
    destroyAll: () => {}
  }
  return api as typeof api & MessageApi
}

export const resolveMessageApi = (messageApi: MessageApi): MessageApi => {
  if (!hasTauriRuntime()) {
    return messageApi
  }

  try {
    const currentWindowLabel = getCurrentWebviewWindow().label
    return mutedMessageWindowLabels.has(currentWindowLabel) ? createMutedMessageApi() : messageApi
  } catch (error) {
    logger.warn('Failed to resolve current window label for message bridge:', error)
    return messageApi
  }
}
