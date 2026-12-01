<template>
  <div class="flex flex-col flex-1 min-h-0">
    <!-- 头部 -->
    <ChatHeader :burn-eligible="burnEligible" />

    <div class="flex-1 flex min-h-0">
      <div class="flex-1 min-h-0">
        <!-- bot用户时显示Bot组件 -->
        <template v-if="isBotUser">
          <Bot />
        </template>
        <n-split
          v-else
          direction="vertical"
          :resize-trigger-size="0"
          class="h-full"
          :min="0.55"
          :max="0.74"
          :default-size="0.74">
          <template #1>
            <ChatMain :burn-eligible="burnEligible" />
          </template>
          <template #2>
            <!-- 输入框和操作列表 -->
            <RoomEncryptionBanner :warnings="roomEncryptionWarnings" />
            <ChatFooter :detail-id="currentSession?.detailId" :burn-eligible="burnEligible" />
          </template>
        </n-split>
      </div>
      <!-- 右侧栏占位：群聊时预留宽度直至 Sidebar 挂载完成，随后由子组件控制宽度（含折叠） -->
      <ChatSidebar />
    </div>
  </div>
</template>
<script setup lang="ts">
import { storeToRefs } from 'pinia'
import RoomEncryptionBanner from '@/components/encryption/RoomEncryptionBanner.vue'
import { useRoomEncryptionStatus } from '@/composables/encryption/useRoomEncryptionStatus'
import { useBurnEligibility } from '@/composables/useBurnEligibility'
import { UserType } from '@/enums'
import { useEncryptionStore } from '@/stores/domains/settings/encryption'
import { useGlobalStore } from '@/stores/domains/widget/global'

const globalStore = useGlobalStore()
const encryptionStore = useEncryptionStore()
const { currentSession } = storeToRefs(globalStore)

// 是否为bot用户
const isBotUser = computed(() => currentSession.value?.account === UserType.BOT)

// 当前房间的加密风险提示（密钥备份关闭 / 安全密钥仅本机 / 加密初始化失败）
const currentSessionRoomId = computed(() => globalStore.currentSessionRoomId ?? '')
const { warnings: roomEncryptionWarnings } = useRoomEncryptionStatus(currentSessionRoomId)
// 阅后即焚能力门禁单点计算：头部 / 消息区 / 底部输入区共用同一结论，避免重复拉取房间隐私
const { eligible: burnEligible } = useBurnEligibility(currentSessionRoomId)

onMounted(() => {
  // 登录后检查 crypto 初始化状态（startClient 中 ensureCrypto 已完成）
  encryptionStore.loadCryptoInitStatus()
})
</script>
<style scoped lang="scss">
/* 面板分隔条：需 !important 覆盖 naive-ui n-split 的默认高度与背景 */
:deep(.n-split .n-split__resize-trigger) {
  height: 16px !important;
  cursor: ns-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  z-index: 998;
  position: relative;
  // 确保不干扰 ChatFooter 的顶部边框
  margin-top: -7px;

  // 主指示线（默认隐藏，hover 时显示）
  &::before {
    content: '';
    position: absolute;
    width: 40px;
    height: 3px;
    background: var(--tjg-text-tertiary);
    border-radius: 2px;
    opacity: 0;
    transition:
      color var(--tjg-motion-duration-normal) ease,
      background-color var(--tjg-motion-duration-normal) ease,
      border-color var(--tjg-motion-duration-normal) ease,
      box-shadow var(--tjg-motion-duration-normal) ease,
      opacity var(--tjg-motion-duration-normal) ease,
      transform var(--tjg-motion-duration-normal) ease;
  }

  // 上下辅助线（默认隐藏，hover 时显示）
  &::after {
    content: '';
    position: absolute;
    width: 20px;
    height: 1px;
    background: transparent;
    border-radius: 1px;
    transition:
      color var(--tjg-motion-duration-normal) ease,
      background-color var(--tjg-motion-duration-normal) ease,
      border-color var(--tjg-motion-duration-normal) ease,
      box-shadow var(--tjg-motion-duration-normal) ease,
      opacity var(--tjg-motion-duration-normal) ease,
      transform var(--tjg-motion-duration-normal) ease;
    opacity: 0;
    box-shadow:
      0 -3px 0 0 color-mix(in srgb, var(--tjg-text-tertiary) 50%, transparent),
      0 3px 0 0 color-mix(in srgb, var(--tjg-text-tertiary) 50%, transparent);
    pointer-events: none;
  }

  // hover 状态 - 显示指示器
  &:hover {
    &::before {
      opacity: 0.8;
      transform: scaleY(1.2);
    }

    &::after {
      opacity: 1;
      box-shadow:
        0 -3px 0 0 color-mix(in srgb, var(--tjg-text-tertiary) 80%, transparent),
        0 3px 0 0 color-mix(in srgb, var(--tjg-text-tertiary) 80%, transparent);
    }
  }

  // active/dragging 状态 - 显示高亮指示器
  &:active {
    &::before {
      opacity: 1;
      transform: scaleY(1.2);
      background: color-mix(in srgb, var(--tjg-color-primary-500) 80%, transparent);
    }

    &::after {
      opacity: 1;
      box-shadow:
        0 -3px 0 0 color-mix(in srgb, var(--tjg-color-primary-500) 80%, transparent),
        0 3px 0 0 color-mix(in srgb, var(--tjg-color-primary-500) 80%, transparent);
    }
  }
}
</style>
