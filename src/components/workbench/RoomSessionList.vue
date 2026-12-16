<template>
  <div ref="listRoot" class="h-full">
    <n-scrollbar ref="msg-scrollbar" class="h-full">
      <div
        v-if="syncLoading"
        class="flex-center gap-10px py-12px text-[length:var(--text-xs)] text-[--tjg-text-primary]">
        <n-spin :size="14" />
        <span>{{ t('message.message_list.sync_loading') }}</span>
      </div>

      <div
        v-if="networkBanner && !syncLoading && !globalStore.currentSessionRoomId"
        class="room-session-list__network-banner sticky top-8px z-[999]">
        <svg class="size-16px flex-shrink-0" aria-hidden="true">
          <use href="#cloudError"></use>
        </svg>
        <span class="leading-tight">{{ networkBanner.text }}</span>
        <button
          v-if="showRetryAction"
          type="button"
          class="ml-auto rounded-full border border-[--tjg-color-danger-600] bg-transparent px-10px py-2px text-[length:var(--text-xs)] leading-tight color-[--tjg-color-danger-600] transition-opacity hover:opacity-80"
          data-test="network-retry"
          @click="() => onRetryNetwork?.()">
          {{ t('common.retry') }}
        </button>
      </div>

      <div
        v-if="sessionList.length > 0"
        role="list"
        :aria-label="t('space.session_list_label')"
        :aria-busy="syncLoading"
        class="room-session-list__body h-full">
        <RecycleScroller
          class="scroller h-full"
          :items="sessionList"
          :item-size="58"
          key-field="roomId"
          v-slot="{ item }">
          <TjgRoomListItem
            :item="item"
            :classes="getItemClasses(item)"
            :menu="visibleMenu(item)"
            :special-menu="visibleSpecialMenu(item)"
            @click="onMsgClick(item)"
            @dblclick="onMsgDblclick(item)"
            @select="(row: SessionItem, menuItem: unknown) => handleSelect(row, menuItem as OPT.RightMenu<SessionItem>)"
            @accept-invite="onAcceptInvite?.($event)"
            @reject-invite="onRejectInvite?.($event)"
            @menu-show="onMenuShow as () => void" />
        </RecycleScroller>
      </div>

      <n-flex v-else-if="sessionLoading" vertical :size="8" class="room-session-list__body relative h-full box-border">
        <div v-for="i in 5" :key="i" class="room-session-list__skeleton">
          <n-skeleton circle class="w-44px h-44px" :sharp="false" />
          <n-flex vertical :size="4" class="flex-1 min-w-0">
            <n-flex align="center" justify="space-between">
              <n-skeleton height="14px" width="60%" :sharp="false" class="rounded-4px" />
              <n-skeleton height="10px" width="30px" :sharp="false" class="rounded-4px" />
            </n-flex>
            <n-skeleton height="12px" width="80%" :sharp="false" class="rounded-4px" />
          </n-flex>
        </div>
      </n-flex>

      <div
        v-else
        class="room-session-list__empty h-full flex-center text-[length:var(--text-xs)] color-[--tjg-text-tertiary]"
        role="status">
        <n-empty :description="emptyDescription" size="large">
          <template #icon>
            <svg class="size-48px opacity-50 color-[--tjg-text-quaternary]" aria-hidden="true">
              <use href="#chat"></use>
            </svg>
          </template>
        </n-empty>
      </div>
    </n-scrollbar>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RecycleScroller } from 'vue-virtual-scroller'
import TjgRoomListItem from '@/components/workbench/TjgRoomListItem.vue'
import type { SessionItem } from '@/stores/domains/chat/chat'
import { useGlobalStore } from '@/stores/domains/widget/global'

type SessionListItem = SessionItem & {
  lastMsg?: string
  lastMsgTime?: string
  isAtMe?: boolean
  highlightCount?: number
  notificationCount?: number
  isTombstoned?: boolean
  membership?: 'join' | 'leave' | 'invite' | 'ban' | 'knock' | undefined
}

type ScrollbarInstance = {
  scrollTo: (options: { top: number; behavior: ScrollBehavior }) => void
}

const { t } = useI18n()
const globalStore = useGlobalStore()
const listRoot = useTemplateRef<HTMLElement>('listRoot')
const msgScrollbar = useTemplateRef<ScrollbarInstance>('msg-scrollbar')

onMounted(() => {
  // n-scrollbar 的滚动容器默认不可聚焦，键盘用户无法滚动会话列表
  listRoot.value?.querySelector('.n-scrollbar-container')?.setAttribute('tabindex', '0')
})
const props = defineProps<{
  sessionList: SessionListItem[]
  syncLoading: boolean
  sessionLoading: boolean
  networkBanner: { text: string; retryable?: boolean } | null
  emptyDescription: string
  getItemClasses: (item: SessionItem) => Record<string, boolean>
  visibleMenu: (item: SessionItem) => OPT.RightMenu[]
  visibleSpecialMenu: (item: SessionItem) => OPT.RightMenu[]
  onMsgClick: (item: SessionItem) => void | Promise<void>
  onMsgDblclick: (item: SessionItem) => void
  onMenuShow: (roomId: string, isShow: boolean) => void
  onRetryNetwork?: () => void | Promise<void>
  onAcceptInvite?: (item: SessionListItem) => void | Promise<void>
  onRejectInvite?: (item: SessionListItem) => void | Promise<void>
}>()

const showRetryAction = computed(() => Boolean(props.networkBanner?.retryable && props.onRetryNetwork))

const handleSelect = (item: SessionItem, menuItem: OPT.RightMenu<SessionItem>) => {
  menuItem.click?.(item)
}

const scrollToIndex = async (index: number) => {
  if (index < 0) return

  await nextTick()
  msgScrollbar.value?.scrollTo({
    top: index * 58 - 204,
    behavior: 'smooth'
  })
}

defineExpose({
  scrollToIndex
})
</script>

<style scoped lang="scss">
@use '@/styles/scss/message';

.room-session-list__body {
  padding: 8px 8px 0;
}

.room-session-list__network-banner {
  margin: 8px 12px 0;
  border: 1px solid var(--tjg-color-danger-500);
  display: flex;
  align-items: center;
  gap: 8px;
  border-radius: 12px;
  background: var(--tjg-color-danger-100);
  padding: 10px 12px;
  font-size: 12px;
  color: var(--tjg-color-danger-600);
}

.room-session-list__skeleton {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 76px;
  margin: 0 8px 4px;
  padding: 12px;
  border-radius: 12px;
}
</style>
