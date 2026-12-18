<template>
  <PermissionGuard :require="'burn-after-read'">
    <!-- 历史 registry-only 私密房补写完成前，禁止开启阅后即焚（P0-5） -->
    <div
      v-if="needsUpgrade"
      data-test="burn-needs-upgrade"
      class="flex-shrink-0 px-12px py-4px flex items-center gap-8px border-t border-[--tjg-border-default]">
      <span class="text-[length:var(--text-sm)] text-[--tjg-text-tertiary]">
        {{ t('chat.header.private_mode_requires_upgrade') }}
      </span>
    </div>
    <div v-else class="flex-shrink-0 px-12px py-4px flex items-center gap-8px border-t border-[--tjg-border-default]">
      <BurnAfterReadToggle
        :enabled="enabled"
        :duration="duration"
        @update:enabled="$emit('update:enabled', $event)"
        @select-duration="$emit('select-duration', $event)" />
      <span class="text-[length:var(--text-sm)] text-[--tjg-text-tertiary]">
        {{ enabled ? t('editor.burn_after_read_enabled') : t('editor.burn_after_read_disabled') }}
      </span>
      <span
        v-if="enabled"
        data-test="burn-receipt-disclosure"
        class="text-[length:var(--text-xs)] text-[--tjg-text-quaternary]">
        {{ t('editor.burn_receipt_disclosure') }}
      </span>
    </div>
  </PermissionGuard>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import BurnAfterReadToggle from '@/components/burn/BurnAfterReadToggle.vue'
import PermissionGuard from '@/components/common/PermissionGuard.vue'

/**
 * 私密模式下输入框上方的「阅后即焚」切换条。
 *
 * 从 `ChatMain.vue` 抽出（该文件 646 行基线、不得增长）。抽出后宿主只留
 * `<BurnAfterReadBar v-if="privateModeActive" ... />` 一行。
 *
 * ⚠️ 服务端不支持该能力时 `PermissionGuard` 直接不渲染 —— 展示一个必定失败的
 * 开关比不展示更糟。
 *
 * ⚠️ 房间仍是「本地登记表私密、服务端未确认」时（`needsUpgrade`），只提示升级，
 * 不渲染开关：否则焚毁承诺会落在一个服务端不认私密的房间上。
 */
defineOptions({ name: 'BurnAfterReadBar' })

defineProps<{ enabled: boolean; duration?: number; needsUpgrade?: boolean }>()
defineEmits<{ 'update:enabled': [boolean]; 'select-duration': [number] }>()

const { t } = useI18n()
</script>
