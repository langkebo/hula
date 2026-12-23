<template>
  <van-action-sheet
    :show="show"
    :title="t('space.discover.title')"
    data-testid="space-discover-sheet"
    @update:show="emit('update:show', $event)">
    <div class="discover" :aria-busy="loading">
      <div class="discover__search">
        <van-search
          v-model="keyword"
          :placeholder="t('space.discover.search_placeholder')"
          :disabled="loading"
          @search="handleSearch"
          @clear="handleClear" />
        <van-button
          size="small"
          type="primary"
          data-testid="space-discover-search"
          :loading="loading"
          :disabled="loading"
          @click="handleSearch">
          {{ t('space.discover.search') }}
        </van-button>
      </div>

      <MobileAsyncState
        :state="listState"
        test-id="space-discover"
        :loading-text="t('space.discover.loading')"
        :empty-text="t('space.no_results')"
        :error-text="errorMessage || t('space.load_failed')"
        @retry="handleSearch">
        <ul class="discover__list">
          <li v-for="space in results" :key="space.spaceId" class="discover__item" data-testid="space-discover-item">
            <div class="discover__row">
              <img class="discover__avatar" :src="avatarOf(space)" alt="" width="40" height="40" />
              <div class="discover__info">
                <p class="discover__name">{{ space.name || space.spaceId }}</p>
                <p class="discover__meta">{{ t('space.member_count_value', { count: space.memberCount }) }}</p>
                <p v-if="space.topic" class="discover__topic">{{ space.topic }}</p>
              </div>
            </div>
            <div class="discover__actions">
              <van-button
                size="small"
                data-testid="space-discover-hierarchy"
                :loading="hierarchyLoadingId === space.spaceId"
                @click="toggleHierarchy(space)">
                {{ hierarchyId === space.spaceId ? t('space.collapse') : t('space.view_hierarchy') }}
              </van-button>
              <van-button
                size="small"
                type="primary"
                data-testid="space-discover-join"
                :loading="joiningId === space.spaceId"
                :disabled="isJoinPending(space.spaceId)"
                @click="handleJoin(space)">
                {{ joinLabel(space) }}
              </van-button>
            </div>

            <div v-if="hierarchyId === space.spaceId" class="discover__children" data-testid="space-discover-children">
              <MobileAsyncState
                :state="hierarchyStateOf(space.spaceId)"
                test-id="space-discover-children"
                :loading-text="t('space.discover.loading')"
                :empty-text="t('space.discover.children_empty')"
                :error-text="t('space.discover.children_load_failed')"
                min-height="96px"
                @retry="retryHierarchy(space)">
                <ul class="discover__child-list">
                  <li
                    v-for="child in childSpaces"
                    :key="child.spaceId"
                    class="discover__child"
                    data-testid="space-discover-child">
                    <img class="discover__avatar" :src="avatarOf(child)" alt="" width="32" height="32" />
                    <div class="discover__info">
                      <p class="discover__name">{{ child.name || child.spaceId }}</p>
                      <p class="discover__meta">{{ t('space.member_count_value', { count: child.memberCount }) }}</p>
                    </div>
                    <van-button
                      size="small"
                      type="primary"
                      data-testid="space-discover-child-join"
                      :loading="joiningId === child.spaceId"
                      :disabled="isJoinPending(child.spaceId)"
                      @click="handleJoin(child)">
                      {{ joinLabel(child) }}
                    </van-button>
                  </li>
                </ul>
              </MobileAsyncState>
            </div>
          </li>
        </ul>
      </MobileAsyncState>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import MobileAsyncState from '@/mobile/components/common/MobileAsyncState.vue'
import {
  matrixSpaceService,
  type SpaceHierarchyRoomEntry,
  type SpaceInfo
} from '@/services/matrix/room/MatrixSpaceService'
import { AvatarUtils } from '@/utils/AvatarUtils'

defineOptions({ name: 'SpaceDiscoverSheet' })

const props = defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  'update:show': [value: boolean]
  joined: [spaceId: string]
}>()

const { t } = useI18n()
const { showFeedback } = useActionFeedback()

const keyword = ref('')
const results = ref<SpaceInfo[]>([])
const loading = ref(false)
const errorMessage = ref('')
const joiningId = ref('')
const joinedIds = ref<string[]>([])
const requestedIds = ref<string[]>([])
const hierarchyId = ref('')
const hierarchyLoadingId = ref('')
const hierarchyLoadFailedId = ref('')
const childSpaces = ref<SpaceInfo[]>([])

let requestSeq = 0

type AsyncState = 'loading' | 'error' | 'empty' | 'ready'

const listState = computed<AsyncState>(() => {
  if (loading.value) return 'loading'
  if (errorMessage.value) return 'error'
  if (results.value.length === 0) return 'empty'
  return 'ready'
})

const hierarchyStateOf = (spaceId: string): AsyncState => {
  if (hierarchyLoadingId.value === spaceId) return 'loading'
  if (hierarchyLoadFailedId.value === spaceId) return 'error'
  if (childSpaces.value.length === 0) return 'empty'
  return 'ready'
}

const avatarOf = (space: SpaceInfo) => AvatarUtils.getAvatarUrl(space.avatarUrl, 40)
const isJoinPending = (spaceId: string) => joinedIds.value.includes(spaceId) || requestedIds.value.includes(spaceId)

const joinLabel = (space: SpaceInfo) => {
  if (joinedIds.value.includes(space.spaceId)) return t('space.membership_join')
  if (requestedIds.value.includes(space.spaceId)) return t('space.knock_success')
  if (space.joinRule === 'knock') return t('space.request_to_join')
  return t('space.join')
}

const toChildSpace = (room: SpaceHierarchyRoomEntry): SpaceInfo | null => {
  if (room.room_type !== 'm.space') return null
  const spaceId = typeof room.room_id === 'string' ? room.room_id : ''
  if (!spaceId) return null
  return {
    spaceId,
    name: typeof room.name === 'string' && room.name ? room.name : spaceId,
    topic: typeof room.topic === 'string' ? room.topic : undefined,
    avatarUrl: typeof room.avatar_url === 'string' ? room.avatar_url : undefined,
    memberCount: typeof room.num_joined_members === 'number' ? room.num_joined_members : 0,
    childCount: Array.isArray(room.children_state) ? room.children_state.length : 0
  }
}

const loadSpaces = async (query: string) => {
  const seq = ++requestSeq
  loading.value = true
  errorMessage.value = ''
  hierarchyId.value = ''
  childSpaces.value = []
  try {
    const list = query
      ? await matrixSpaceService.searchSpaces(query, 20, { throwOnError: true })
      : await matrixSpaceService.getPublicSpaces(50, { throwOnError: true })
    if (seq !== requestSeq) return
    results.value = list
  } catch {
    if (seq !== requestSeq) return
    results.value = []
    errorMessage.value = t('space.load_failed')
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

const handleSearch = () => {
  void loadSpaces(keyword.value.trim())
}

const handleClear = () => {
  keyword.value = ''
  void loadSpaces('')
}

const toggleHierarchy = async (space: SpaceInfo) => {
  if (hierarchyId.value === space.spaceId) {
    hierarchyId.value = ''
    childSpaces.value = []
    return
  }

  hierarchyId.value = space.spaceId
  hierarchyLoadingId.value = space.spaceId
  hierarchyLoadFailedId.value = ''
  childSpaces.value = []
  try {
    const { rooms } = await matrixSpaceService.getSpaceHierarchy(space.spaceId, { maxDepth: 2 })
    if (hierarchyId.value !== space.spaceId) return
    childSpaces.value = rooms
      .map(toChildSpace)
      .filter((child): child is SpaceInfo => child !== null && child.spaceId !== space.spaceId)
  } catch {
    if (hierarchyId.value === space.spaceId) {
      childSpaces.value = []
      hierarchyLoadFailedId.value = space.spaceId
    }
  } finally {
    if (hierarchyLoadingId.value === space.spaceId) hierarchyLoadingId.value = ''
  }
}

const retryHierarchy = (space: SpaceInfo) => {
  hierarchyId.value = ''
  hierarchyLoadFailedId.value = ''
  void toggleHierarchy(space)
}

const handleJoin = async (space: SpaceInfo) => {
  if (isJoinPending(space.spaceId)) return
  joiningId.value = space.spaceId
  try {
    if (space.joinRule === 'knock') {
      await matrixSpaceService.knockSpace(space.spaceId)
      requestedIds.value = [...requestedIds.value, space.spaceId]
      showFeedback(t('space.knock_success'), 'success')
    } else {
      await matrixSpaceService.joinSpace(space.spaceId)
      joinedIds.value = [...joinedIds.value, space.spaceId]
      showFeedback(t('space.join_success'), 'success')
      emit('joined', space.spaceId)
    }
  } catch {
    showFeedback(t(space.joinRule === 'knock' ? 'space.knock_failed' : 'space.join_failed'), 'error')
  } finally {
    joiningId.value = ''
  }
}

watch(
  () => props.show,
  (show) => {
    if (!show) return
    keyword.value = ''
    errorMessage.value = ''
    hierarchyId.value = ''
    childSpaces.value = []
    void loadSpaces('')
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.discover {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 70vh;
  padding: 12px 16px 20px;
  overflow-y: auto;
}

.discover__search {
  display: flex;
  align-items: center;
  gap: 8px;
}

.discover__error {
  margin: 0;
  color: var(--tjg-color-danger-500);
}

.discover__state {
  display: flex;
  justify-content: center;
  padding: 16px 0;
}

.discover__list,
.discover__child-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.discover__item {
  padding: 10px 12px;
  border: 1px solid var(--tjg-border-default);
  border-radius: var(--tjg-radius-lg);
  background: var(--tjg-surface-panel);
}

.discover__row,
.discover__child {
  display: flex;
  align-items: center;
  gap: 10px;
}

.discover__avatar {
  flex-shrink: 0;
  border-radius: var(--tjg-radius-md);
  object-fit: cover;
}

.discover__info {
  flex: 1;
  min-width: 0;
}

.discover__name {
  margin: 0;
  overflow: hidden;
  font-weight: var(--tjg-font-weight-semibold);
  color: var(--tjg-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.discover__meta,
.discover__topic {
  margin: 2px 0 0;
  overflow: hidden;
  color: var(--tjg-text-tertiary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.discover__actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.discover__children {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--tjg-border-default);
}
</style>
