<template>
  <div class="join-room-pane flex-1 min-h-0 flex flex-col">
    <!-- 草稿恢复提示 -->
    <Transition name="hint-fade">
      <div v-if="showRestoredHint" class="join-room-pane__hint" role="status" aria-live="polite">
        <svg class="size-14px" aria-hidden="true"><use href="#info"></use></svg>
        <span>{{ t('common.draft_restored') }}</span>
      </div>
    </Transition>

    <!-- 入口切换：按 ID 加入 / 发现公开房间 -->
    <div class="join-room-pane__tabs" role="tablist" :aria-label="t('room.join.title')">
      <button
        type="button"
        role="tab"
        class="join-room-pane__tab"
        :class="{ 'join-room-pane__tab--active': activeTab === 'join' }"
        :aria-selected="activeTab === 'join'"
        @click="switchTab('join')">
        {{ t('room.join.tab_join') }}
      </button>
      <button
        type="button"
        role="tab"
        class="join-room-pane__tab"
        :class="{ 'join-room-pane__tab--active': activeTab === 'discover' }"
        :aria-selected="activeTab === 'discover'"
        @click="switchTab('discover')">
        {{ t('room.join.tab_discover') }}
      </button>
    </div>

    <template v-if="activeTab === 'join'">
      <n-scrollbar class="flex-1 min-h-0">
        <n-form
          ref="formRef"
          :model="formData"
          :rules="rules"
          label-placement="left"
          label-width="80"
          class="px-20px py-16px">
          <n-alert type="info" :bordered="false" class="mb-16px">
            {{ t('room.join.format_hint') }}
          </n-alert>

          <n-form-item :label="t('room.join.room_id_or_alias')" path="roomIdOrAlias">
            <n-input
              v-model:value="formData.roomIdOrAlias"
              :placeholder="t('room.join.room_id_or_alias_placeholder')"
              clearable />
          </n-form-item>

          <n-form-item :label="t('room.join.reason')" path="reason">
            <n-input
              v-model:value="formData.reason"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :placeholder="t('room.join.reason_placeholder')" />
          </n-form-item>
        </n-form>
      </n-scrollbar>

      <!-- 底部操作栏 -->
      <div
        class="join-room-pane__footer flex items-center justify-end gap-12px px-20px py-12px border-t border-[--tjg-border-layout-divider]">
        <n-button type="primary" :loading="joining" @click="handleJoin">
          {{ t('room.join.join') }}
        </n-button>
      </div>
    </template>

    <n-scrollbar v-else class="flex-1 min-h-0">
      <div class="px-20px py-16px">
        <PublicRoomDiscovery
          :rooms="publicRooms"
          :loading="discoveryLoading"
          :next-batch="discoveryNextBatch"
          @search="handleDiscoverySearch"
          @load-more="handleDiscoveryLoadMore"
          @join="handleDiscoveryJoin" />
      </div>
    </n-scrollbar>
  </div>
</template>

<script setup lang="ts">
import type { FormInst, FormRules } from 'naive-ui'
import { useI18n } from 'vue-i18n'
import { openMsgSession } from '@/composables/chat/openMsgSession'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { RoomTypeEnum } from '@/enums'
import { matrixSearchService, type RoomSearchResult } from '@/services/matrix/MatrixSearchService'
import { matrixRoomActionFacade } from '@/services/matrix/room/RoomFacade'
import { useRightViewDraftStore } from '@/stores/domains/widget/rightViewDraft'
import { createLogger } from '@/utils/Logger'
import PublicRoomDiscovery from './PublicRoomDiscovery.vue'
import type { RoomCardData } from './RoomCard.vue'

const logger = createLogger('JoinRoomPane')
const RESTORED_HINT_DURATION = 3000

type JoinTab = 'join' | 'discover'

const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const draftStore = useRightViewDraftStore()
const formRef = ref<FormInst>()
const joining = ref(false)
const showRestoredHint = ref(false)
const activeTab = ref<JoinTab>('join')
const publicRooms = ref<RoomCardData[]>([])
const discoveryLoading = ref(false)
const discoveryNextBatch = ref<string | null>(null)
const discoveryQuery = ref('')
let discoveryLoaded = false

const formData = reactive({
  roomIdOrAlias: '',
  reason: ''
})

const rules: FormRules = {
  roomIdOrAlias: [
    { required: true, message: t('room.join.room_id_or_alias_required'), trigger: 'blur' },
    { min: 3, max: 255, message: t('room.join.room_id_or_alias_length'), trigger: 'blur' }
  ]
}

const toRoomCardData = (room: RoomSearchResult): RoomCardData => ({
  roomId: room.roomId,
  name: room.roomName,
  numJoinedMembers: room.memberCount,
  ...(room.topic !== undefined ? { topic: room.topic } : {}),
  ...(room.avatarUrl !== undefined ? { avatarUrl: room.avatarUrl } : {}),
  ...(room.isFederated !== undefined ? { isFederated: room.isFederated } : {})
})

const loadPublicRooms = async (query: string, since?: string | null) => {
  discoveryLoading.value = true
  try {
    const page = await matrixSearchService.searchPublicRoomsPage(query, since ? { since } : undefined)
    const rooms = page.rooms.map(toRoomCardData)
    if (since) {
      const existingIds = new Set(publicRooms.value.map((room) => room.roomId))
      publicRooms.value = [...publicRooms.value, ...rooms.filter((room) => !existingIds.has(room.roomId))]
    } else {
      publicRooms.value = rooms
    }
    discoveryNextBatch.value = page.nextBatch
  } catch (error: unknown) {
    logger.error('Failed to load public rooms:', error)
    showFeedback(t('room.discovery.load_failed'), 'error')
  } finally {
    discoveryLoading.value = false
  }
}

const handleDiscoverySearch = async (query: string) => {
  discoveryQuery.value = query
  await loadPublicRooms(query)
}

const handleDiscoveryLoadMore = async (nextBatch: string | null) => {
  if (!nextBatch) {
    return
  }
  await loadPublicRooms(discoveryQuery.value, nextBatch)
}

const switchTab = (tab: JoinTab) => {
  activeTab.value = tab
  if (tab === 'discover' && !discoveryLoaded) {
    discoveryLoaded = true
    void loadPublicRooms(discoveryQuery.value)
  }
}

const joinRoomByTarget = async (roomIdOrAlias: string) => {
  joining.value = true
  try {
    const room = await matrixRoomActionFacade.joinRoom(roomIdOrAlias)
    showFeedback(t('room.join.success'), 'success')
    // 加入成功后清除草稿
    draftStore.clearJoinRoom()
    const roomId = room?.roomId || roomIdOrAlias
    // 进入房间
    await openMsgSession(roomId, RoomTypeEnum.GROUP)
    const { default: router } = await import('@/router')
    void router.back()
  } catch (error: unknown) {
    logger.error('Failed to join room:', error)
    const err = error as { errcode?: string; error?: string }
    if (err?.errcode === 'M_NOT_FOUND') {
      showFeedback(t('room.join.not_found'), 'error')
    } else if (err?.errcode === 'M_ALREADY_JOINED' || err?.error?.includes('already')) {
      showFeedback(t('room.join.already_joined'), 'warning')
    } else if (err?.errcode === 'M_FORBIDDEN') {
      showFeedback(t('room.join.forbidden'), 'error')
    } else {
      showFeedback(t('room.join.failed'), 'error')
    }
  } finally {
    joining.value = false
  }
}

const handleJoin = async () => {
  try {
    await formRef.value?.validate()
  } catch {
    return
  }
  await joinRoomByTarget(formData.roomIdOrAlias)
}

const handleDiscoveryJoin = async (roomId: string) => {
  await joinRoomByTarget(roomId)
}

// 自动同步草稿
watch(
  formData,
  (value) => {
    draftStore.saveJoinRoom({ ...value })
  },
  { deep: true }
)

onMounted(() => {
  const draft = draftStore.joinRoom
  const hasDraft = draft.roomIdOrAlias.trim().length > 0 || draft.reason.trim().length > 0

  if (hasDraft) {
    formData.roomIdOrAlias = draft.roomIdOrAlias
    formData.reason = draft.reason
    showRestoredHint.value = true
    draftStore.setRestoredHint('joinRoom')
    setTimeout(() => {
      showRestoredHint.value = false
      if (draftStore.restoredHint === 'joinRoom') {
        draftStore.setRestoredHint(null)
      }
    }, RESTORED_HINT_DURATION)
  }
})
</script>

<style scoped lang="scss">
.join-room-pane {
  background: var(--tjg-surface-panel);
}

.join-room-pane__hint {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 20px;
  background: var(--tjg-color-primary-50);
  color: var(--tjg-color-primary-600, var(--tjg-color-primary-500));
  font-size: 12px;
  border-bottom: 1px solid var(--tjg-color-primary-100);
}

.join-room-pane__tabs {
  display: flex;
  gap: var(--tjg-space-2);
  padding: 8px 20px;
  border-bottom: 1px solid var(--tjg-border-layout-divider);
}

.join-room-pane__tab {
  padding: 4px 12px;
  border-radius: 6px;
  font-size: 13px;
  color: var(--tjg-text-secondary);
  background: transparent;
  transition:
    color 0.2s ease,
    background-color 0.2s ease;
}

.join-room-pane__tab--active {
  color: var(--tjg-color-primary-600, var(--tjg-color-primary-500));
  background: var(--tjg-color-primary-50);
}

.hint-fade-enter-active,
.hint-fade-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.hint-fade-enter-from,
.hint-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .join-room-pane__tab,
  .hint-fade-enter-active,
  .hint-fade-leave-active {
    transition: none;
  }
}
</style>
