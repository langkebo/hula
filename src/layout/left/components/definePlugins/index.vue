<template>
  <!-- 弹出框 -->
  <n-modal v-model:show="isShow" :mask-closable="false" class="w-390px border-rd-8px" role="dialog" aria-modal="true">
    <div class="bg-[--tjg-surface-elevated] min-h-350px h-full box-border flex flex-col">
      <!-- 顶部图片加上操作栏 -->
      <div class="h-140px relative w-full p-6px box-border">
        <img
          class="absolute blur-6px rounded-t-6px z-1 top-0 left-0 w-full h-140px object-cover"
          src="/img/dispersion-bg.png"
          :alt="t('home.action.plugin_background')" />
        <img
          class="absolute rounded-t-6px z-2 top-0 left-0 w-full h-140px object-cover"
          src="/img/dispersion-bg.png"
          :alt="t('home.action.plugin_background')" />

        <MacCloseButton v-if="isMac()" color="primary" class="z-10 relative" @click="isShow = false" />

        <svg
          v-if="isWindows()"
          @click="isShow = false"
          v-clickable="t('common.close')"
          class="z-10 color-[--tjg-text-primary] w-12px h-12px absolute top-6px right-6px cursor-pointer select-none">
          <use href="#close"></use>
        </svg>
      </div>

      <n-flex justify="space-between" align="center">
        <n-flex :size="4" align="center" class="p-18px truncate flex-1 min-w-0">
          <p class="text-[length:var(--text-base)] text-[--tjg-text-primary] leading-loose truncate flex-1 min-w-0">
            {{ t('home.action.plugin_manage') }}
          </p>
          <div
            class="ml-6px p-[4px_8px] size-fit bg-[--bate-bg] rounded-8px text-[length:var(--text-xs)] text-[--bate-color] text-center flex-shrink-0">
            Beta
          </div>
        </n-flex>

        <n-tabs
          :value="viewMode"
          :on-update:value="(v: any) => (viewMode = v)"
          class="w-76px h-28px mr-22px flex-shrink-0"
          type="segment"
          animated>
          <n-tab name="card">
            <template #default>
              <svg class="size-16px" aria-hidden="true"><use href="#view-grid-card"></use></svg>
            </template>
          </n-tab>
          <n-tab name="list">
            <template #default>
              <svg class="size-16px" aria-hidden="true"><use href="#view-grid-list"></use></svg>
            </template>
          </n-tab>
        </n-tabs>
      </n-flex>

      <Transition name="slide-up" mode="out-in">
        <Card v-if="viewMode === 'card'" />
        <List v-else />
      </Transition>
    </div>
  </n-modal>
</template>
<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import MacCloseButton from '@/components/common/MacCloseButton.vue'
import { usePluginsStore } from '@/stores/domains/settings/plugins'
import { isMac, isWindows } from '@/utils/PlatformConstants'
import Card from './Card.vue'
import List from './List.vue'

/** 是否展示插件管理弹窗 */
const isShow = defineModel<boolean>({ default: false })
const { viewMode } = storeToRefs(usePluginsStore())
const { t } = useI18n()
</script>

<style scoped lang="scss">
.slide-up-enter-active,
.slide-up-leave-active {
  transition:
    color var(--tjg-motion-duration-slow) ease-out,
    background-color var(--tjg-motion-duration-slow) ease-out,
    border-color var(--tjg-motion-duration-slow) ease-out,
    box-shadow var(--tjg-motion-duration-slow) ease-out,
    opacity var(--tjg-motion-duration-slow) ease-out,
    transform var(--tjg-motion-duration-slow) ease-out;
}

.slide-up-enter-from {
  opacity: 0;
  transform: translateX(30px);
}

.slide-up-leave-to {
  opacity: 0;
  transform: translateY(-30px);
}
</style>
