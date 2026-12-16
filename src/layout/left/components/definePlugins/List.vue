<template>
  <div>
    <FloatBlockList
      :data-source="allPlugins"
      item-key="title"
      :item-height="70"
      max-height="280px"
      style-id="plugins-hover-classes">
      <template #item="{ item: plugin, index }">
        <n-flex align="center" justify="space-between" class="p-[10px_20px]">
          <n-flex :size="14" align="center">
            <n-flex align="center" justify="center" class="size-48px rounded-50% bg-[--plugin-icon-bg]">
              <Transition mode="out-in">
                <svg
                  v-if="plugin.state === PluginEnum.NOT_INSTALLED || plugin.state === PluginEnum.DOWNLOADING"
                  class="size-34px color-[--tjg-text-quaternary]"
                  aria-hidden="true">
                  <use :href="`#${plugin.icon}`"></use>
                </svg>
                <template v-else>
                  <svg class="size-34px color-[--tjg-text-secondary]" aria-hidden="true">
                    <use :href="`#${plugin.iconAction || plugin.icon}`"></use>
                  </svg>
                </template>
              </Transition>
            </n-flex>

            <n-flex vertical :size="10">
              <n-flex align="center" :size="6">
                <p class="text-[length:var(--text-sm)] text-[--tjg-text-secondary] pl-4px">{{ plugin.title }}</p>

                <Transition>
                  <svg
                    v-if="plugin.isAdd && plugin.state !== PluginEnum.BUILTIN"
                    class="color-[--tjg-text-secondary] size-14px"
                    aria-hidden="true">
                    <use href="#notOnTop"></use>
                  </svg>
                </Transition>
              </n-flex>

              <Transition mode="out-in">
                <n-flex
                  v-if="plugin.state === PluginEnum.UNINSTALLING"
                  class="relative rounded-22px bg-[--tag-danger-bg] size-fit p-[4px_8px]">
                  <p class="text-[length:var(--text-xs)] text-[--tjg-color-danger-500] text-center">
                    {{ t('home.plugins.status.uninstalling') }}
                  </p>
                </n-flex>

                <n-flex
                  v-else-if="plugin.state === PluginEnum.BUILTIN"
                  class="relative rounded-22px bg-[--tag-neutral-bg] size-fit p-[4px_8px]">
                  <p class="text-[length:var(--text-xs)] text-[--tjg-text-tertiary] text-center">
                    {{ t('home.plugins.status.builtin') }}
                  </p>
                </n-flex>

                <n-flex v-else class="relative rounded-22px bg-[--tag-info-bg] size-fit p-[4px_8px]">
                  <p class="text-[length:var(--text-xs)] text-[--tjg-color-info-500] text-center">
                    {{ plugin.version }}
                  </p>
                </n-flex>
              </Transition>
            </n-flex>
          </n-flex>

          <!-- 未安装和下载中状态 -->
          <n-flex
            v-if="plugin.state === PluginEnum.NOT_INSTALLED || plugin.state === PluginEnum.DOWNLOADING"
            vertical
            justify="center"
            align="center"
            :size="8"
            class="box bg-[--tjg-surface-subtle]">
            <!-- 在下载中进度条 -->
            <n-flex
              @click="handleState(plugin)"
              align="center"
              class="relative"
              :class="[plugin.state === PluginEnum.DOWNLOADING ? 'downloading' : 'size-full']">
              <div
                :style="{
                  width: plugin.state === PluginEnum.DOWNLOADING ? `${plugin.progress * 0.6}px` : 'auto'
                }"
                :class="[
                  plugin.progress < 100 ? 'rounded-l-0 rounded-r-0' : 'rounded-2px',
                  plugin.progress > 0 ? 'h-40px border-(1px solid transparent)' : 'h-40px'
                ]"
                v-if="plugin.state === PluginEnum.DOWNLOADING"
                class="bg-[--plugin-downloading-bg]">
                <p class="absolute-center text-[length:var(--text-xs)] text-[--plugin-downloading-text]">
                  {{ plugin.progress }}%
                </p>
              </div>

              <p v-else class="text-[length:var(--text-xs)] text-[--tjg-text-secondary] text-center w-full">
                {{ t('home.plugins.actions.install') }}
              </p>
            </n-flex>
          </n-flex>

          <!-- 卸载中 -->
          <n-spin v-if="plugin.state === PluginEnum.UNINSTALLING" :stroke="'var(--danger-text)'" :size="22" />

          <!-- 插件操作 -->
          <n-popover
            v-if="plugin.state === PluginEnum.INSTALLED || index === isCurrently"
            :show="isCurrently === index"
            style="padding: 0"
            :show-arrow="false"
            trigger="click"
            placement="bottom">
            <template #trigger>
              <svg
                @click.stop="isCurrently = index"
                class="size-22px rotate-90"
                v-clickable="plugin.title ? `${t('home.action.more')} ${plugin.title}` : t('home.action.more')">
                <use href="#more"></use>
              </svg>
            </template>

            <div class="action-item">
              <div class="menu-list">
                <div v-clickable v-if="!plugin.isAdd" @click="handleAdd(plugin)" class="menu-item">
                  <svg class="text-[--tjg-color-info-500]" aria-hidden="true"><use href="#add"></use></svg>
                  <p class="text-[--tjg-color-info-500]">{{ t('home.plugins.actions.pin') }}</p>
                </div>
                <div v-clickable v-else @click="handleDelete(plugin)" class="menu-item">
                  <svg class="color-[--danger-text]" aria-hidden="true"><use href="#reduce"></use></svg>
                  <p class="text-[--danger-text]">{{ t('home.plugins.actions.unpin') }}</p>
                </div>
                <div v-clickable @click="handleUnload(plugin)" class="menu-item">
                  <svg aria-hidden="true"><use href="#delete"></use></svg>
                  <p>{{ t('home.plugins.actions.uninstall') }}</p>
                </div>
              </div>
            </div>
          </n-popover>
        </n-flex>
      </template>
    </FloatBlockList>
  </div>
</template>

<script setup lang="ts">
import { emitTo } from '@tauri-apps/api/event'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { cloneDeep } from 'es-toolkit'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import FloatBlockList from '@/components/common/FloatBlockList.vue'
import { PluginEnum } from '@/enums'
import { usePluginsList } from '@/layout/left/config.tsx'
import { usePluginsStore } from '@/stores/domains/settings/plugins'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { useTimerManager } from '@/utils/TimerManager'

const { t } = useI18n()
const appWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
const pluginsStore = usePluginsStore()
const pluginsList = usePluginsList()
const timerManager = useTimerManager()
const { plugins } = storeToRefs(pluginsStore)
const isCurrently = ref(-1)
const allPlugins = ref([] as STO.Plugins<PluginEnum>[])
const pluginsLists = ref<STO.Plugins<PluginEnum>[]>(cloneDeep(pluginsList.value))

// 同步插件状态
const syncPlugins = (list: STO.Plugins<PluginEnum>[]) =>
  list.map((item: STO.Plugins<PluginEnum>) => {
    const matched = plugins.value.find((z: STO.Plugins<PluginEnum>) => z.url === item.url)
    return matched
      ? {
          ...item,
          state: matched.state,
          isAdd: matched.isAdd
        }
      : item
  })

const handleState = (plugin: STO.Plugins<PluginEnum>) => {
  if (plugin.state === PluginEnum.INSTALLED) return
  plugin.state = PluginEnum.DOWNLOADING
  const interval = timerManager.setInterval(() => {
    if (plugin.progress < 100) {
      plugin.progress += 50
    } else {
      timerManager.clearInterval(interval)
      plugin.state = PluginEnum.INSTALLED
      plugin.progress = 0
      pluginsStore.addPlugin(plugin)
    }
  }, 500)
}

const handleUnload = (plugin: STO.Plugins<PluginEnum>) => {
  plugin.state = PluginEnum.UNINSTALLING
  timerManager.setTimeout(() => {
    handleDelete(plugin)
    plugin.state = PluginEnum.NOT_INSTALLED
    plugin.progress = 0
    pluginsStore.removePlugin(plugin)
  }, 2000)
}

const handleDelete = (p: STO.Plugins<PluginEnum>) => {
  const plugin = plugins.value.find((i) => i.url === p.url)
  if (plugin) {
    timerManager.setTimeout(() => {
      pluginsStore.updatePlugin({ ...plugin, isAdd: false })
      p.isAdd = false
      if (appWindow) emitTo(appWindow.label, 'startResize')
    }, 300)
  }
}

const handleAdd = (p: STO.Plugins<PluginEnum>) => {
  const plugin = plugins.value.find((i) => i.url === p.url)
  if (plugin) {
    timerManager.setTimeout(() => {
      pluginsStore.updatePlugin({ ...plugin, isAdd: true })
      p.isAdd = true
      if (appWindow) emitTo(appWindow.label, 'startResize')
    }, 300)
  }
}

const closeMenu = (event: Event) => {
  const e = event.target as HTMLInputElement
  if (!e.matches('.action-item')) {
    isCurrently.value = -1
  }
}

watch(
  pluginsList,
  (latest) => {
    pluginsLists.value = cloneDeep(latest)
    allPlugins.value = syncPlugins(pluginsLists.value)
  },
  { immediate: false }
)

onMounted(() => {
  allPlugins.value = syncPlugins(pluginsLists.value)
  window.addEventListener('click', closeMenu, true)
})

onUnmounted(() => {
  window.removeEventListener('click', closeMenu, true)
  timerManager.clearAll()
})
</script>

<style scoped lang="scss">
@use '@/styles/scss/global/variable.scss' as *;

.box {
  @apply relative select-none cursor-pointer size-fit w-60px h-40px rounded-8px overflow-hidden;
  transition:
    color var(--tjg-motion-duration-normal),
    background-color var(--tjg-motion-duration-normal),
    border-color var(--tjg-motion-duration-normal),
    box-shadow var(--tjg-motion-duration-normal),
    opacity var(--tjg-motion-duration-normal),
    transform var(--tjg-motion-duration-normal);
}

.downloading {
  width: 60px;
  background: var(--progress-bg);
}

.action-item {
  @include menu-item-style();
  left: -80px;
  @include menu-list();
}

.v-enter-active,
.v-leave-active {
  transition: opacity var(--tjg-motion-duration-xslow) ease;
}

.v-enter-from,
.v-leave-to {
  opacity: 0;
}
</style>
