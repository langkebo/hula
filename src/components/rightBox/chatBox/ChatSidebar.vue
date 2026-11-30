<template>
  <div
    data-testid="chat-sidebar"
    :style="panelStyle"
    class="flex-shrink-0 flex flex-col transition-[width,transform,opacity,color,background-color,border-color,box-shadow] duration-300 h-full"
    :class="[panelClass, 'relative']">
    <div
      v-clickable
      v-show="isGroup && !isHidden"
      role="button"
      :aria-label="isCollapsed ? t('home.chat_sidebar.toggle.expand') : t('home.chat_sidebar.toggle.collapse')"
      :aria-expanded="!isCollapsed"
      @click.stop="toggle"
      class="absolute top-1/2 -left-14px -translate-y-1/2 cursor-pointer bg-[--tjg-surface-sidebar-selected] h-48px w-14px rounded-l-12px flex items-center justify-center opacity-100 hover:opacity-80 transition-opacity z-10 shadow-sm border border-r-0 border-[--tjg-border-default]">
      <svg
        :class="isCollapsed ? 'rotate-180' : 'rotate-0'"
        class="size-14px color-[--tjg-text-tertiary] transition-transform"
        aria-hidden="true">
        <use href="#left-arrow"></use>
      </svg>
    </div>

    <div v-if="isDrawerOpen" :class="backdropClass" data-testid="chat-sidebar-backdrop" @click="collapse" />

    <div
      v-if="isGroup && !isCollapsed && !isHidden && !isDrawer"
      data-testid="chat-sidebar-resize"
      class="absolute left-0 top-0 bottom-0 w-6px z-20 cursor-col-resize"
      @pointerdown="startDrag" />

    <div v-if="isGroup && !isCollapsed && !isHidden" class="relative z-10 flex flex-col h-full overflow-hidden">
      <!-- 公告面板 (MW-ANNOUNCEMENT-002: 替代独立窗口) -->
      <AnnouncementPanel v-if="showAnnouncementPanel" :room-id="currentRoomId" @close="showAnnouncementPanel = false" />

      <!-- 群公告预览 -->
      <n-flex
        v-if="!showAnnouncementPanel"
        vertical
        :size="10"
        class="p-12px border-b border-[--tjg-border-default] shrink-0 bg-[--tjg-surface-panel]">
        <n-flex
          align="center"
          justify="space-between"
          :size="8"
          class="cursor-pointer"
          @click="handleOpenAnnoun(announNum === 0 && isAddAnnoun)">
          <span class="text-[var(--text-sm)] font-medium color-[--tjg-text-primary] truncate flex-1 min-w-0">
            {{ t('home.chat_sidebar.announcement.title') }}
          </span>
          <svg
            class="size-14px color-[--tjg-text-secondary] shrink-0 transition-transform hover:color-[--tjg-text-primary]"
            aria-hidden="true">
            <use v-if="announNum === 0 && isAddAnnoun" href="#plus"></use>
            <use v-else href="#right"></use>
          </svg>
        </n-flex>

        <!-- 公告加载失败提示 -->
        <n-flex v-if="announError" class="h-60px bg-[--tjg-surface-search] rounded-8px" align="center" justify="center">
          <div class="text-center">
            <p class="text-[var(--text-xs)] color-[--tjg-color-danger-500] mb-6px">
              {{ t('home.chat_sidebar.announcement.load_failed') }}
            </p>
            <n-button size="tiny" tertiary type="error" @click="announcementStore.loadGroupAnnouncements()">
              {{ t('home.chat_sidebar.actions.retry') }}
            </n-button>
          </div>
        </n-flex>

        <!-- 公告内容 -->
        <div v-else class="max-h-68px overflow-hidden relative">
          <p class="text-[var(--text-xs)] color-[--tjg-text-secondary] leading-relaxed line-clamp-3">
            <template v-if="announNum === 0">
              {{ t('home.chat_sidebar.announcement.default') }}
            </template>
            <template v-else-if="announcementSegments.length > 0">
              <template v-for="(segment, index) in announcementSegments" :key="`${index}-${segment.text}`">
                <span
                  v-clickable
                  v-if="segment.isLink"
                  class="cursor-pointer hover:underline text-[--tjg-color-primary-500]"
                  @click.stop="openAnnouncementLink(segment.text)">
                  {{ segment.text }}
                </span>
                <template v-else>{{ segment.text }}</template>
              </template>
            </template>
            <template v-else>{{ announcementContent }}</template>
          </p>
        </div>
      </n-flex>

      <!-- 房间外部关联（G-08）：无数据时组件内部整块不渲染 -->
      <RoomExternalIds v-if="currentRoomId" :room-id="currentRoomId" />

      <!-- Tab 选项卡机制 -->
      <div class="flex items-center shrink-0 pr-8px">
        <n-tabs
          v-model:value="activeTab"
          type="line"
          size="small"
          class="chat-sidebar-tabs flex-1 min-w-0"
          :tabs-padding="12"
          justify-content="space-evenly">
          <n-tab-pane name="members" :tab="t('home.chat_sidebar.tabs.members')"></n-tab-pane>
          <n-tab-pane name="files" :tab="t('home.chat_sidebar.tabs.files')"></n-tab-pane>
          <n-tab-pane name="pins" :tab="t('home.chat_sidebar.tabs.pins')"></n-tab-pane>
          <n-tab-pane name="favorites" :tab="t('home.chat_sidebar.tabs.favorites')"></n-tab-pane>
        </n-tabs>
        <n-button
          size="tiny"
          quaternary
          circle
          :aria-label="t('chat.header.search_messages')"
          @click="openMessageSearch">
          <template #icon>
            <svg class="size-14px color-[--tjg-text-secondary]" aria-hidden="true"><use href="#search"></use></svg>
          </template>
        </n-button>
      </div>

      <!-- 动态内容区域 -->
      <div v-show="activeTab === 'members'" class="flex flex-col flex-1 min-h-0">
        <!-- 成员搜索与统计 -->
        <n-flex
          align="center"
          justify="space-between"
          class="px-12px py-8px shrink-0 border-b border-[--tjg-border-default]">
          <span v-if="!isSearch" class="text-[var(--text-xs)] font-medium color-[--tjg-text-tertiary]">
            {{ t('home.chat_sidebar.online_members', { count: onlineCountDisplay }) }}
          </span>
          <n-input
            v-else
            :on-input="handleSearch"
            @blur="handleBlur"
            ref="inputInstRef"
            v-model:value="searchRef"
            clearable
            :placeholder="t('home.chat_sidebar.search.placeholder')"
            type="text"
            size="small"
            spellCheck="false"
            autoComplete="off"
            class="flex-1 bg-[--tjg-surface-search] border-none rounded-[var(--tjg-radius-md)] text-[var(--text-xs)]">
            <template #prefix>
              <svg class="size-12px color-[--tjg-text-tertiary]" aria-hidden="true">
                <use href="#search"></use>
              </svg>
            </template>
          </n-input>
          <n-button
            v-if="!isSearch"
            size="tiny"
            quaternary
            circle
            :aria-label="t('common.search')"
            @click="handleSelect">
            <template #icon>
              <svg class="size-14px color-[--tjg-text-secondary]" aria-hidden="true"><use href="#search"></use></svg>
            </template>
          </n-button>
        </n-flex>

        <!-- 成员列表（按 presence 分在线/离线两组） -->
        <div class="flex-1 min-h-0 relative">
          <div id="image-chat-sidebar" class="h-full overflow-y-auto px-6px py-4px" @scroll="handleScroll($event)">
            <template v-for="item in visibleMemberItems" :key="item.key">
              <!-- 分组标题 -->
              <div
                v-clickable
                v-if="item.kind === 'header'"
                :data-testid="`group-header-${item.group}`"
                :role="item.group === 'offline' ? 'button' : undefined"
                :aria-expanded="item.group === 'offline' ? !offlineCollapsed : undefined"
                class="flex items-center gap-4px h-32px px-8px select-none text-[var(--text-xs)] color-[--tjg-text-tertiary]"
                :class="
                  item.group === 'offline' ? 'cursor-pointer hover:color-[--tjg-text-secondary]' : 'cursor-default'
                "
                @click="item.group === 'offline' && toggleOffline()">
                <svg
                  v-if="item.group === 'offline'"
                  class="size-10px color-[--tjg-text-tertiary] transition-transform"
                  :class="offlineCollapsed ? 'rotate-0' : 'rotate-90'"
                  aria-hidden="true">
                  <use href="#right"></use>
                </svg>
                <span>
                  {{
                    item.group === 'online'
                      ? t('home.chat_sidebar.groups.online')
                      : t('home.chat_sidebar.groups.offline')
                  }}—{{ item.count }}
                </span>
              </div>
              <!-- 成员行 -->
              <n-popover
                v-else
                :ref="(el: any) => (infoPopoverRefs[item.user.uid] = el)"
                trigger="click"
                placement="left"
                :show-arrow="false"
                style="padding: 0; background: var(--tjg-surface-panel)">
                <template #trigger>
                  <ContextMenu
                    :content="item.user"
                    @select="$event.click(item.user, 'Sidebar')"
                    :menu="optionsList"
                    :special-menu="report">
                    <n-flex
                      @click="onClickMember(item.user)"
                      :key="item.user.uid"
                      :size="10"
                      align="center"
                      justify="space-between"
                      class="item">
                      <n-flex align="center" :size="8" class="flex-1 truncate">
                        <div class="relative inline-flex items-center justify-center">
                          <n-avatar
                            round
                            class="grayscale"
                            :class="{ 'grayscale-0': item.user.activeStatus === OnlineEnum.ONLINE }"
                            :size="26"
                            :color="'var(--tjg-text-inverse)'"
                            fallback-src="/logo.png"
                            :src="AvatarUtils.getAvatarUrl(item.user.avatar)"
                            @load="userLoadedMap[item.user.uid] = true"
                            @error="userLoadedMap[item.user.uid] = true" />
                        </div>
                        <n-flex vertical :size="2" class="flex-1 truncate">
                          <p
                            :title="item.user.name"
                            class="text-[var(--text-xs)] truncate flex-1 leading-tight color-[--tjg-text-primary]">
                            {{ item.user.myName ? item.user.myName : item.user.name }}
                          </p>
                          <n-flex
                            v-if="item.user.userStateId && getUserState(item.user.userStateId)"
                            align="center"
                            :size="4"
                            class="flex-1">
                            <img
                              class="size-12px"
                              :src="getUserState(item.user.userStateId)?.url"
                              :alt="translateStateTitle(getUserState(item.user.userStateId)?.title)" />
                            <span
                              class="text-[10px] text-[--tjg-text-tertiary] flex-1 min-w-0 truncate"
                              :title="translateStateTitle(getUserState(item.user.userStateId)?.title)">
                              {{ translateStateTitle(getUserState(item.user.userStateId)?.title) }}
                            </span>
                          </n-flex>
                        </n-flex>
                      </n-flex>

                      <div
                        v-if="item.user.roleId === RoleEnum.LORD"
                        class="flex px-4px bg-[--tjg-color-danger-500]30 py-3px rounded-4px size-fit select-none">
                        <p class="text-(10px [--tjg-color-danger-soft-text])">
                          {{ t('home.chat_sidebar.roles.owner') }}
                        </p>
                      </div>
                      <div
                        v-if="item.user.roleId === RoleEnum.ADMIN"
                        class="flex px-4px bg-[--tjg-color-primary-100] py-3px rounded-4px size-fit select-none">
                        <p class="text-(10px [--tjg-color-primary-text])">{{ t('home.chat_sidebar.roles.admin') }}</p>
                      </div>
                    </n-flex>
                  </ContextMenu>
                </template>
                <!-- 用户个人信息框 -->
                <InfoPopover
                  v-if="selectKey === item.user.uid"
                  :uid="item.user.uid"
                  :activeStatus="item.user.activeStatus" />
              </n-popover>
            </template>
          </div>
        </div>
      </div>

      <!-- 文件 Tab：房间附件列表（分页扫描 /messages） -->
      <ChatSidebarFiles :active="activeTab === 'files'" :room-id="currentRoomId" />

      <!-- 置顶 Tab：PinnedMessageBanner 列表 -->
      <div v-show="activeTab === 'pins'" class="flex-1 min-h-0 flex flex-col">
        <div class="flex-1 min-h-0 overflow-y-auto px-6px py-4px">
          <PinnedMessageBanner
            v-if="pinnedMessages.length > 0"
            :events="pinnedMessages"
            :can-set-sticky="canSetSticky"
            @navigate="handleNavigateToMessage"
            @cancel-sticky="handleCancelSticky" />
          <EmptyState v-else compact icon="mdi:pin-outline" :description="t('home.chat_sidebar.empty.pins')" />
        </div>
      </div>

      <!-- 收藏 Tab -->
      <div v-show="activeTab === 'favorites'" class="flex-1 min-h-0 flex flex-col">
        <FavoritesPanel v-if="currentRoomId" :room-id="currentRoomId" />
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useDebounceFn } from '@vueuse/core'
import type { InputInst } from 'naive-ui'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import AnnouncementPanel from '@/components/room/AnnouncementPanel.vue'
import PinnedMessageBanner from '@/components/room/PinnedMessageBanner.vue'
import { useChatMain } from '@/composables/chat/useChatMain'
import { useChatSidebar } from '@/composables/chat/useChatSidebar'
import { useRoomType } from '@/composables/chat/useRoomType'
import { useLinkSegments } from '@/composables/common/useLinkSegments'
import { useMitt } from '@/composables/common/useMitt'
import { useOperationFeedback } from '@/composables/common/useOperationFeedback'
import { useTauriListener } from '@/composables/common/useTauriListener'
import { useWindow } from '@/composables/common/useWindow'
import { usePinnedMessage } from '@/composables/room/usePinnedMessage'
import { MittEnum, OnlineEnum, RoleEnum, WsResponseMessageType } from '@/enums'
import { matrixContactService } from '@/services/matrix/user/MatrixContactService'
import type { UserItem } from '@/services/types'
import { useAnnouncementStore } from '@/stores/domains/chat/announcement'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useUserStatusStore } from '@/stores/domains/user/userStatus'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { AvatarUtils } from '@/utils/AvatarUtils'
import { createLogger } from '@/utils/Logger'
import ChatSidebarFiles from './ChatSidebarFiles.vue'
import FavoritesPanel from './FavoritesPanel.vue'
import RoomExternalIds from './RoomExternalIds.vue'
import { useListWindow } from './useListWindow'

const logger = createLogger('ChatSidebar')

const { t } = useI18n()
const { reportFailure } = useOperationFeedback()
const appWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null

// F-1 修复：Tauri 监听器统一走 useTauriListener（onUnmounted 自动 unlisten）
const { addListener } = useTauriListener()
// F-1 修复：async onMounted 里注册的 mitt handler（getCurrentInstance 已失效，不自动清理），
// 收集其 cleanup 函数，onUnmounted 时统一移除，避免组件反复进出会话累积回调。
const mittCleanups: Array<() => void> = []
const emit = defineEmits<(e: 'ready') => void>()
useWindow()
const groupStore = useGroupStore()
const globalStore = useGlobalStore()
const announcementStore = useAnnouncementStore()
const { clearAnnouncements } = announcementStore
const showAnnouncementPanel = ref(false)
const currentRoomId = computed(() => globalStore.currentSessionRoomId)
// 当前群聊在线人数：只统计当前房间已加载成员，避免全量房间扫描与头像状态不一致
const onlineCountDisplay = computed(() => groupStore.currentRoomOnlineCount)
const isGroup = useRoomType().isGroup
// 公告相关计算属性
const { announcementContent, announNum, announError, isAddAnnoun } = storeToRefs(announcementStore)
const { segments: announcementSegments, openLink: openAnnouncementLink } = useLinkSegments(announcementContent)

const activeTab = ref('members')
/** 是否是搜索模式 */
const isSearch = ref(false)
const searchRef = ref('')
const searchRequestId = ref(0)
let lastSearchKeyword = '' // 上一次已生效的过滤关键字，避免同一关键字重复过滤
/** List中的Popover组件实例 */
const infoPopoverRefs = ref<Record<string, { setShow: (show: boolean) => void } | null>>({})
const inputInstRef = ref<InputInst | null>(null)
const sidebar = useChatSidebar({ isGroup })
const { isCollapsed, isDrawer, isDrawerOpen, isHidden, panelClass, toggle, collapse } = sidebar
const { backdropClass, panelStyle, startDrag } = sidebar
/** 打开消息搜索面板 */
const openMessageSearch = () => useMitt.emit(MittEnum.OPEN_ROOM_SEARCH)
const { optionsList, report, selectKey } = useChatMain()

// 用于稳定展示的用户列表
const displayedUserList = ref<UserItem[]>([])
/** 用户信息加载状态 */
const userLoadedMap = ref<Record<string, boolean>>({})

// ==== P0-1: 成员列表按 presence 分在线/离线两组 ====
interface MemberHeaderItem {
  key: string
  kind: 'header'
  group: 'online' | 'offline'
  count: number
}
interface MemberRowItem {
  key: string
  kind: 'member'
  user: UserItem
}
type MemberListItem = MemberHeaderItem | MemberRowItem

/** 离线组默认折叠 */
const offlineCollapsed = ref(true)
const toggleOffline = () => {
  offlineCollapsed.value = !offlineCollapsed.value
}

/** 按 presence 将成员分为在线/离线两组（在线 = activeStatus === ONLINE） */
const groupedMembers = computed(() => {
  const online = displayedUserList.value.filter((m) => m.activeStatus === OnlineEnum.ONLINE)
  const offline = displayedUserList.value.filter((m) => m.activeStatus !== OnlineEnum.ONLINE)
  return { online, offline, onlineCount: online.length, offlineCount: offline.length }
})

/** 列表渲染用的扁平项：分组标题 + 成员行（离线组折叠时不包含其成员） */
const memberListItems = computed<MemberListItem[]>(() => {
  const items: MemberListItem[] = []
  const { online, offline, onlineCount, offlineCount } = groupedMembers.value
  items.push({ key: 'header-online', kind: 'header', group: 'online', count: onlineCount })
  for (const m of online) items.push({ key: `member-online-${m.uid}`, kind: 'member', user: m })
  if (offlineCount > 0) {
    items.push({ key: 'header-offline', kind: 'header', group: 'offline', count: offlineCount })
    if (!offlineCollapsed.value) {
      for (const m of offline) items.push({ key: `member-offline-${m.uid}`, kind: 'member', user: m })
    }
  }
  return items
})

// 成员渲染窗口（PF-A02）：loadMoreGroupMembers 只是重拉成员、并非真分页
const { visibleItems: visibleMemberItems, handleScroll: handleMemberListScroll } = useListWindow({
  items: memberListItems,
  resetKey: () => globalStore.currentSessionRoomId,
  onReachBottom: () => !groupStore.userListOptions.loading && groupStore.loadMoreGroupMembers()
})

watch(
  () => [globalStore.currentSessionRoomId, isGroup.value] as const,
  async ([roomId, isGroupChat], prevValue) => {
    const [prevRoomId, prevIsGroup] = prevValue ?? [undefined, undefined]
    if (!roomId || !isGroupChat) {
      clearAnnouncements()
      return
    }

    if (roomId === prevRoomId && prevIsGroup === isGroupChat) {
      return
    }

    try {
      await announcementStore.loadGroupAnnouncements(roomId)
    } catch (error) {
      logger.error('Failed to refresh group announcements:', error)
      reportFailure(error, 'common.load_failed')
    }
  },
  { immediate: true }
)

const onClickMember = async (item: UserItem) => {
  selectKey.value = item.uid

  // 获取用户的最新数据，并更新 pinia
  matrixContactService.getUserByIds([item.uid]).then((users) => {
    if (users && users.length > 0) {
      groupStore.updateUserItem(item.uid, users[0])
    }
  })
}

const filterByKeyword = (list: UserItem[], keyword: string): UserItem[] => {
  if (!keyword) return Array.isArray(list) ? [...list] : []
  return list.filter((member) => {
    const matchName = member.name?.toLowerCase().includes(keyword)
    const matchMyName = member.myName?.toLowerCase().includes(keyword)
    return matchName || matchMyName
  })
}

// 监听成员源列表变化：搜索态下同步重算过滤结果，避免成员更新后列表仍是旧快照
watch(
  () => groupStore.userList,
  (newList) => {
    const list = Array.isArray(newList) ? newList : []
    displayedUserList.value = filterByKeyword(list, searchRef.value.trim().toLowerCase())
  },
  { immediate: true }
)

/**
 * 监听搜索输入过滤用户
 * @param value 输入值
 */
const handleSearch = useDebounceFn((value: string) => {
  searchRef.value = value
  const keyword = value.trim().toLowerCase()

  // 关键字未变化时不重复过滤，降低大群成员列表的重算开销
  if (keyword === lastSearchKeyword) return
  lastSearchKeyword = keyword

  displayedUserList.value = filterByKeyword(groupStore.userList, keyword)
}, 200)

const handleBlur = () => {
  if (searchRef.value) return
  isSearch.value = false
  searchRequestId.value++
  lastSearchKeyword = ''
  displayedUserList.value = Array.isArray(groupStore.userList) ? [...groupStore.userList] : []
}

/**
 * 处理滚动事件
 * @param event 滚动事件
 */
const handleScroll = (event: Event) => {
  if (!searchRef.value.trim()) handleMemberListScroll(event)
}

/**
 * 切换搜索模式并自动聚焦输入框
 */
const handleSelect = () => {
  isSearch.value = !isSearch.value

  if (isSearch.value) {
    nextTick(() => {
      inputInstRef.value?.select()
    })
  } else {
    searchRequestId.value++
    searchRef.value = ''
    lastSearchKeyword = ''
    displayedUserList.value = Array.isArray(groupStore.userList) ? [...groupStore.userList] : []
  }
}

/**
 * 打开群公告
 */
const handleOpenAnnoun = (_isAdd: boolean) => {
  showAnnouncementPanel.value = true
}

const userStatusStore = useUserStatusStore()
const { stateList } = storeToRefs(userStatusStore)

const getUserState = (stateId: string) => {
  return stateList.value.find((state: { id: string }) => state.id === stateId)
}

const translateStateTitle = (title?: string) => {
  if (!title) return ''
  const key = `auth.onlineStatus.states.${title}`
  const translated = t(key)
  return translated === key ? title : translated
}

// ==== P0-4: 置顶消息接线 ====
const pinnedMessageFlow = usePinnedMessage({ roomId: () => currentRoomId.value })
const { pinnedMessages, canSetSticky } = pinnedMessageFlow

/** 点击置顶消息：通过 mitt 通知 ChatMain 跳转定位到该消息 */
const handleNavigateToMessage = (eventId: string) => {
  useMitt.emit(MittEnum.NAVIGATE_TO_MESSAGE, { roomId: currentRoomId.value, eventId })
}

/** 取消置顶：调用 composable unpin 后，通知 ChatMain 等其它置顶横幅实例刷新 */
const handleCancelSticky = async (eventId: string) => {
  await pinnedMessageFlow.unpin(eventId)
  useMitt.emit(MittEnum.PINNED_EVENTS_CHANGED, { roomId: currentRoomId.value })
}

/** 置顶消息变更（来自消息右键菜单的 pin/unpin）→ 刷新侧栏置顶列表 */
const onPinnedEventsChanged = (payload: { roomId?: string } | undefined) => {
  if (payload?.roomId && payload.roomId === currentRoomId.value) {
    pinnedMessageFlow.load().catch((e) => logger.error('Failed to refresh pinned messages:', e))
  }
}

// 房间切换时加载置顶消息
watch(
  () => currentRoomId.value,
  () => {
    pinnedMessageFlow.load().catch((e) => logger.error('Failed to load pinned messages:', e))
  },
  { immediate: true }
)

if (appWindow) {
  addListener(
    appWindow.listen<{ hasAnnouncements?: boolean }>('announcementUpdated', async (event) => {
      if (event.payload) {
        const { hasAnnouncements } = event.payload
        if (hasAnnouncements) {
          // 初始化群公告
          await announcementStore.loadGroupAnnouncements()
          await nextTick()
        }
      }
    }),
    'sidebar-announcement-updated'
  )
}

onMounted(async () => {
  // 通知父级：Sidebar 已挂载，可移除占位
  emit('ready')

  mittCleanups.push(
    useMitt.on(`${MittEnum.INFO_POPOVER}-Sidebar`, (event: { uid: string }) => {
      selectKey.value = event.uid
      infoPopoverRefs.value[event.uid]?.setShow(true)
    })
  )

  mittCleanups.push(
    useMitt.on(MittEnum.OPEN_ANNOUNCEMENT_PANEL, () => {
      showAnnouncementPanel.value = true
    })
  )

  // 置顶消息变更 → 刷新侧栏置顶列表
  mittCleanups.push(useMitt.on(MittEnum.PINNED_EVENTS_CHANGED, onPinnedEventsChanged))

  if (appWindow) {
    addListener(
      appWindow.listen('announcementClear', async () => {
        clearAnnouncements()
      }),
      'sidebar-announcement-clear'
    )
  }

  // 初始化时获取当前群组用户的信息
  if (groupStore.userList.length > 0) {
    // 初始展示当前列表
    displayedUserList.value = [...groupStore.userList]
    const currentRoom = globalStore.currentSessionRoomId
    if (currentRoom) {
      const matrixMembers = displayedUserList.value.map((u) => ({
        userId: u.uid,
        displayName: u.name ?? null,
        avatarUrl: u.avatar ?? null,
        membership: 'join' as const,
        powerLevel: 0,
        isModerator: false,
        isCreator: false,
        name: u.name,
        uid: u.uid,
        account: u.account,
        avatar: u.avatar,
        activeStatus: u.activeStatus,
        roleId: u.roleId ?? 0,
        lastOptTime: u.lastOptTime,
        ...(u.myName !== undefined ? { myName: u.myName } : {}),
        ...(u.userStateId !== undefined ? { userStateId: u.userStateId } : {})
      }))
      groupStore.updateMemberCache(currentRoom, matrixMembers)
    }
    const handleAnnounInitOnEvent = (shouldReload: boolean) => {
      return async (event: unknown) => {
        if (shouldReload || event) {
          await announcementStore.loadGroupAnnouncements()
        }
      }
    }
    // 监听群公告消息
    mittCleanups.push(useMitt.on(WsResponseMessageType.ROOM_GROUP_NOTICE_MSG, handleAnnounInitOnEvent(true)))
    mittCleanups.push(useMitt.on(WsResponseMessageType.ROOM_EDIT_GROUP_NOTICE_MSG, handleAnnounInitOnEvent(true)))
  }
})

onUnmounted(() => {
  groupStore.cleanupSession()
  useMitt.off(MittEnum.PINNED_EVENTS_CHANGED, onPinnedEventsChanged)
  // F-1 修复：清理 async onMounted 中注册的 mitt handler（防重复响应、内存增长）
  mittCleanups.forEach((cleanup) => cleanup())
  mittCleanups.length = 0
})
</script>

<style scoped lang="scss">
@use '@/styles/scss/chat-sidebar';

// P3-4 实验性修复：阻止成员列表滚动到边界时链式传播到 body
#image-chat-sidebar {
  overscroll-behavior: contain;
}
</style>
