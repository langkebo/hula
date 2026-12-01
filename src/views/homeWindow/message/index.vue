<template>
  <ListWorkbenchShell class="message-list-page" role="main" :aria-label="t('home.action.message_short_title')">
    <template #toolbar>
      <MessageSessionToolbar
        :title="t('home.action.message_short_title')"
        :aria-label="t('home.action.message_short_title')"
        :search-keyword="searchKeyword"
        :session-type-filter="sessionTypeFilter"
        :session-engagement-filter="sessionEngagementFilter"
        :session-sort="sessionSort"
        :filtered-count="filteredSessionList.length"
        :total-count="sessionList.length"
        :hidden-count="hiddenSessionCount"
        @update:search-keyword="setSearchKeyword"
        @update:session-type-filter="setSessionTypeFilter"
        @update:session-engagement-filter="setSessionEngagementFilter"
        @update:session-sort="setSessionSort"
        show-create-dm-action
        @create-dm="handleOpenCreateDm"
        @open-hidden-sessions="handleOpenHiddenSessions" />
    </template>

    <template #default>
      <RoomSessionList
        ref="sessionListRef"
        :session-list="filteredSessionList"
        :sync-loading="syncLoading"
        :session-loading="chatStore.sessionOptions.isLoading"
        :network-banner="networkBanner"
        :empty-description="emptyDescription"
        :get-item-classes="getItemClasses"
        :visible-menu="visibleMenu"
        :visible-special-menu="visibleSpecialMenu"
        :on-msg-click="onMsgClick"
        :on-msg-dblclick="handleMsgDblclick"
        :on-menu-show="handleMenuShow"
        :on-retry-network="retrySessions"
        :on-accept-invite="handleAcceptInvite"
        :on-reject-invite="handleRejectInvite" />

      <CreateDmDialog v-model:show="showCreateDm" @created="handleDmCreated" />
    </template>
  </ListWorkbenchShell>
</template>
<script lang="ts" setup>
defineOptions({ name: 'message' })

import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useI18n } from 'vue-i18n'
import CreateDmDialog from '@/components/dm/CreateDmDialog.vue'
import ListWorkbenchShell from '@/components/workbench/ListWorkbenchShell.vue'
import MessageSessionToolbar from '@/components/workbench/MessageSessionToolbar.vue'
// biome-ignore lint/style/useImportType: SFC is used in <template> at runtime (session list), must stay a runtime import
import RoomSessionList from '@/components/workbench/RoomSessionList.vue'
import { openMsgSession, openMsgSessionByRoomId } from '@/composables/chat/openMsgSession'
import { useMessage } from '@/composables/chat/useMessage'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useTauriListener } from '@/composables/common/useTauriListener'
import { openSecretChatUnlock } from '@/composables/secretChat/useSecretChatGate'
import { useMessageSessionFilters } from '@/composables/workbench/useMessageSessionFilters'
import { useSessionListState } from '@/composables/workbench/useSessionListState'
import { useWorkbenchSessionQuerySync } from '@/composables/workbench/useWorkbenchSessionQuerySync'
import { MittEnum, RoomTypeEnum } from '@/enums' // Removed MsgEnum, UserType
import { WORKBENCH_SESSION_ENGAGEMENT_FILTERS, WORKBENCH_SESSION_TYPE_FILTERS } from '@/router/spaceNavigation'
import {
  isPrivateRoom,
  loadPrivateRoomRegistry,
  migrateFromHiddenSessions
} from '@/services/matrix/privateChat/privateRoomRegistry'
import { matrixRoomActionFacade } from '@/services/matrix/room/RoomFacade'
import type { SessionItem } from '@/stores/domains/chat/chat'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useGroupStore } from '@/stores/domains/chat/group'
import { useRoomStore } from '@/stores/domains/chat/room'
import { isSecretChatUnlocked } from '@/stores/domains/settings/secretChatSession'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { hasTauriRuntime } from '@/utils/AppHarness'
import { createLogger } from '@/utils/Logger'
import { useTimerManager } from '@/utils/TimerManager'

const logger = createLogger('MessageList')

const { t } = useI18n()
const timerManager = useTimerManager()
const route = useRoute()
const router = useRouter()
const MESSAGE_ROUTE_NAME = 'message'

const appWindow = hasTauriRuntime() ? WebviewWindow.getCurrent() : null
const chatStore = useChatStore()
const globalStore = useGlobalStore()
const groupStore = useGroupStore()
const roomStore = useRoomStore()
const settingStore = useSettingStore()
const { addListener } = useTauriListener()
const { showFeedback } = useActionFeedback()
const { handleMsgClick, handleMsgDelete, handleMsgDblclick, visibleMenu, visibleSpecialMenu } = useMessage()

// 包装 handleMsgClick：更新会话状态后跳转路由到 /message/:roomId，
// 使右侧栏 rightView 从 'empty' 切换到 'chat'
const enterSession = async (item: SessionItem) => {
  await handleMsgClick(item)
  if (route.params.roomId !== item.roomId) {
    await router.push({ name: MESSAGE_ROUTE_NAME, params: { roomId: item.roomId } }).catch(() => {})
  }
}

// 被邀请房间（membership=invite）点击即接受邀请再进入：直接打开会以非成员身份
// 拉取时间线，服务端连续返回 403（messages/sticky_events/receipt），界面只看到错误。
// joinRoom 幂等，走服务层封装（R1）。
const onMsgClick = async (item: SessionItem) => {
  if (item.membership === 'invite') {
    try {
      await matrixRoomActionFacade.joinRoom(item.roomId)
      await chatStore.getSessionList(true)
    } catch (err) {
      logger.error('[message] Failed to accept room invite:', err)
      return
    }
  }
  await enterSession(item)
}

const {
  sessionList,
  syncLoading,
  networkBanner,
  retrySessions,
  handleMenuShow,
  getItemClasses,
  invalidateSessionCache
} = useSessionListState()

// 接受邀请：RoomInviteActions 内部已调用 joinRoom 完成加入，这里刷新会话列表
// （让 membership 从 invite 变为 join、只读覆盖层随之消失）并直接打开该会话。
const handleAcceptInvite = async (item: SessionItem) => {
  await chatStore.getSessionList(true)
  await enterSession({ ...item, membership: 'join' })
}

// 拒绝邀请：RoomInviteActions 内部已 leaveRoom，刷新列表移除该会话。
const handleRejectInvite = async () => {
  await chatStore.getSessionList(true)
}

const {
  searchKeyword,
  sessionTypeFilter,
  sessionEngagementFilter,
  sessionSort,
  filteredSessionList,
  setSearchKeyword,
  setSessionTypeFilter,
  setSessionEngagementFilter,
  setSessionSort,
  ensureSessionVisible
} = useMessageSessionFilters(sessionList)

const sessionListRef = ref<InstanceType<typeof RoomSessionList> | null>(null)
let clearUnreadTimer: number | null = null // Moved this up

// 已隐藏（私密）会话数量：驱动工具栏「已隐藏」入口角标。
// 口径与列表过滤统一为私密房间登记表（`isPrivateRoom`），不再读会话 `hide`。
const hiddenSessionCount = computed(() => sessionList.value.filter((item) => isPrivateRoom(item.roomId)).length)

// 房间分离同步：把历史 hide 会话一次性迁入私密房间登记表，之后普通列表据此排除。
// 只需跑一次（迁移幂等），避免每次会话变动都打 account data。
let privateRoomsSynced = false
watch(
  () => sessionList.value.length,
  async (length) => {
    if (length === 0 || privateRoomsSynced) return
    privateRoomsSynced = true
    try {
      await loadPrivateRoomRegistry()
      await migrateFromHiddenSessions(sessionList.value.filter((item) => item.hide).map((item) => item.roomId))
    } catch (err) {
      privateRoomsSynced = false
      logger.warn('sync private room registry failed (will retry on next session change):', err)
    }
  },
  { immediate: true }
)

// 新建私聊：桌面唯一入口，加密与私密在创建前确认
const showCreateDm = ref(false)

const handleOpenCreateDm = () => {
  showCreateDm.value = true
}

const handleDmCreated = async (roomId: string) => {
  await openMsgSessionByRoomId(roomId)
}

// 方案B：隐藏会话入口统一收口到消息列表。未配置密码时提示先设置；
// 已配置但未解锁时先弹解锁框（不跳转），已解锁才进入 /secretChat。
const handleOpenHiddenSessions = () => {
  if (!settingStore.isSecretChatConfigured()) {
    showFeedback(t('home.secret_chat.no_password'), 'warning')
    return
  }
  if (!isSecretChatUnlocked()) {
    openSecretChatUnlock('/secretChat')
    return
  }
  void router.push('/secretChat')
}

const ensureSessionListLoaded = async (): Promise<void> => {
  if (route.path !== '/message') return
  if (chatStore.sessionOptions.isLoading || syncLoading.value) return
  if (sessionList.value.length > 0) return
  if (roomStore.roomList.length === 0) return

  await retrySessions()
}

const emptyDescription = computed(() => {
  if (
    searchKeyword.value.trim() ||
    sessionTypeFilter.value !== WORKBENCH_SESSION_TYPE_FILTERS.all ||
    sessionEngagementFilter.value !== WORKBENCH_SESSION_ENGAGEMENT_FILTERS.all
  ) {
    return t('space.empty_filtered_sessions')
  }

  return t('space.empty_sessions')
})
useWorkbenchSessionQuerySync({
  routeName: MESSAGE_ROUTE_NAME,
  searchKeyword,
  sessionTypeFilter,
  sessionEngagementFilter,
  sessionSort,
  setSearchKeyword,
  setSessionTypeFilter,
  setSessionEngagementFilter,
  setSessionSort
})

watch(
  () => chatStore.currentSessionInfo,
  async (newVal) => {
    if (newVal) {
      ensureSessionVisible(newVal.roomId)
      // 避免重复调用：如果新会话与当前会话相同，跳过处理，不然会触发两次
      if (newVal.roomId === globalStore.currentSessionRoomId) {
        return
      }

      // 判断是否是群聊
      if (newVal.type === RoomTypeEnum.GROUP) {
        const sessionItem = {
          ...newVal,
          memberNum: groupStore.countInfo?.memberNum,
          remark: groupStore.countInfo?.remark,
          myName: groupStore.countInfo?.myName
        }
        onMsgClick(sessionItem)
      } else {
        // 非群聊直接传递原始信息
        const sessionItem = newVal as SessionItem
        onMsgClick(sessionItem)
      }
    }
  },
  { immediate: true }
)

// 监听路由变化：当切换回/message页面且有选中会话时，延迟2秒后清空未读并上报
watch(
  () => route.path,
  async (newPath) => {
    // 清理之前的定时器
    if (clearUnreadTimer) {
      clearTimeout(clearUnreadTimer)
      clearUnreadTimer = null
    }

    // 只在路由切换到/message时处理
    if (newPath === '/message') {
      await ensureSessionListLoaded()
      // 检查是否有选中的会话
      const currentRoomId = globalStore.currentSessionRoomId
      if (currentRoomId) {
        const session = chatStore.getSession(currentRoomId)
        // 如果选中的会话有未读数，则延迟2秒后清空并上报
        if (session?.unreadCount && session.unreadCount > 0) {
          clearUnreadTimer = timerManager.setTimeout(() => {
            chatStore.markSessionRead(currentRoomId)
            clearUnreadTimer = null
          }, 2000)
        }
      }
    }
  },
  { immediate: true }
)

watch(
  () => roomStore.roomList.length,
  async (roomCount, previousCount) => {
    if (roomCount <= 0) return
    if (sessionList.value.length > 0) return
    if (previousCount === roomCount && previousCount !== 0) return
    await ensureSessionListLoaded()
  }
)

// 全局搜索 / 深链跳转：路由携带 eventId 时，进入会话后复用 ChatMain 的消息跳转能力定位到该消息
watch(
  () => [route.params.roomId, route.query.eventId] as const,
  async ([roomId, eventId]) => {
    if (typeof roomId !== 'string' || !roomId || typeof eventId !== 'string' || !eventId) return
    await openMsgSessionByRoomId(roomId)
    // 等待 ChatBox/ChatMain 挂载后再广播跳转事件
    await nextTick()
    useMitt.emit(MittEnum.NAVIGATE_TO_MESSAGE, { roomId, eventId })
    // 消费后移除 query，避免刷新 / 路由回退时重复定位
    if (typeof route.query.eventId === 'string') {
      const restQuery = { ...route.query }
      delete restQuery.eventId
      await router.replace({ name: MESSAGE_ROUTE_NAME, params: { roomId }, query: restQuery }).catch(() => {})
    }
  },
  { immediate: true }
)

onBeforeMount(async () => {
  // 从联系人页面切换回消息页面的时候自动定位到选中的会话
  useMitt.emit(MittEnum.LOCATE_SESSION, { roomId: globalStore.currentSessionRoomId })
})

// useMitt 监听器必须在同步 setup 上下文中注册，确保 onUnmounted 自动清理生效。
// 若放在 onMounted 的 await 之后，getCurrentInstance() 返回 null，onUnmounted 静默失效导致内存泄漏。
useMitt.on(MittEnum.UPDATE_SESSION_LAST_MSG, (payload?: { roomId?: string }) => {
  const roomId = payload?.roomId
  if (!roomId) return
  invalidateSessionCache()
})
useMitt.on(MittEnum.DELETE_SESSION, async (roomId: string) => {
  await handleMsgDelete(roomId)
})
useMitt.on(MittEnum.LOCATE_SESSION, async (e: { roomId: string }) => {
  ensureSessionVisible(e.roomId)
  const index = filteredSessionList.value.findIndex((item) => item.roomId === e.roomId)
  if (index !== -1) {
    await sessionListRef.value?.scrollToIndex(index)
  }
})

onMounted(async () => {
  // SysNTF 通知处理

  // 会话切换已通过 openMsgSession 中的防抖优化
  if (appWindow && appWindow.label === 'home') {
    await addListener(
      appWindow.listen('search_to_msg', (event: { payload: { uid: string; roomType: number } }) => {
        openMsgSession(event.payload.uid, event.payload.roomType)
      }),
      'search_to_msg'
    )
  }
})

onUnmounted(() => {
  // 清理未读清空的定时器，避免内存泄漏
  if (clearUnreadTimer) {
    clearTimeout(clearUnreadTimer)
    clearUnreadTimer = null
  }
})
</script>

<style lang="scss" scoped>
@use '@/styles/scss/message';

.message-list-page {
  background: var(--tjg-surface-panel);
}

#image-no-data {
  @apply size-full mt-60px text-[--tjg-text-primary] text-[length:var(--tjg-font-size-base)];
}
</style>
