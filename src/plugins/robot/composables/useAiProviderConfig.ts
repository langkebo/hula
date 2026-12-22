import { ref } from 'vue'
import { useSiliconFlow } from '@/services/siliconflow'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('AiProviderConfig')

export type AIProvider = 'tjg' | 'siliconflow' | 'openclaw'

const STORAGE_KEYS = {
  AI_PROVIDER: 'tjg-chat-ai-provider'
}

interface UseAiProviderConfigOptions {
  fetchModelList: () => Promise<void>
  modelList: { value: unknown[] }
}

export const useAiProviderConfig = (options: UseAiProviderConfigOptions) => {
  const { fetchModelList, modelList } = options

  const aiProvider = ref<AIProvider>('tjg')

  const siliconFlowConfig = ref({
    apiKey: '',
    baseUrl: 'https://api.siliconflow.cn',
    model: 'deepseek-ai/DeepSeek-V3'
  })

  const {
    isConnected: isSiliconFlowConnected,
    isConnecting: isSiliconFlowConnecting,
    availableModels: siliconFlowModels,
    currentModel: siliconFlowCurrentModel,
    error: siliconFlowError,
    connect: connectSiliconFlow,
    testConnection: testSiliconFlow,
    sendMessage: sendSiliconFlowMessage
  } = useSiliconFlow()

  const loadSavedConfig = () => {
    try {
      const savedProvider = localStorage.getItem(STORAGE_KEYS.AI_PROVIDER)
      if (savedProvider && ['tjg', 'siliconflow', 'openclaw'].includes(savedProvider)) {
        aiProvider.value = savedProvider as AIProvider
      }
    } catch (e) {
      logger.error('加载保存的配置失败:', e)
    }
  }

  const saveAiProvider = (provider: AIProvider) => {
    localStorage.setItem(STORAGE_KEYS.AI_PROVIDER, provider)
  }

  const handleProviderChange = async (provider: AIProvider) => {
    saveAiProvider(provider)

    if (provider === 'openclaw') {
      logger.debug('OpenClaw 模式，使用 OpenClaw 网关协议')
    } else {
      if (modelList.value.length === 0) {
        await fetchModelList()
      }
    }
  }

  return {
    aiProvider,
    siliconFlowConfig,
    isSiliconFlowConnected,
    isSiliconFlowConnecting,
    siliconFlowModels,
    siliconFlowCurrentModel,
    siliconFlowError,
    connectSiliconFlow,
    testSiliconFlow,
    sendSiliconFlowMessage,
    loadSavedConfig,
    handleProviderChange
  }
}
