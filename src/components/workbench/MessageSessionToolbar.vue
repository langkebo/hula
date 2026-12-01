<template>
  <div class="message-session-toolbar">
    <n-flex vertical :size="12" class="message-session-toolbar__content">
      <n-flex align="center" justify="space-between">
        <n-flex align="center" :size="8">
          <span class="message-session-toolbar__title">{{ resolvedTitle }}</span>
          <span v-if="showSummaryBadge" class="message-session-toolbar__summary">
            {{ filteredCount }}/{{ totalCount }}
          </span>
        </n-flex>
        <n-flex :size="8">
          <!-- 新建私聊：桌面唯一入口，加密与私密都在创建前确认 -->
          <n-button
            v-if="showCreateDmAction"
            quaternary
            circle
            size="small"
            :aria-label="t('dm.create.title')"
            :title="t('dm.create.title')"
            data-test="create-dm-entry"
            @click="emit('createDm')">
            <template #icon>
              <n-icon>
                <svg aria-hidden="true"><use href="#message" /></svg>
              </n-icon>
            </template>
          </n-button>
          <!-- 已隐藏会话入口（方案B）：与右键「设为私密聊天」形成闭环，
               隐藏会话统一从消息列表进入，替代原好友页顶部的私密聊天入口 -->
          <n-badge v-if="hiddenCount > 0" :value="hiddenCount" :max="99">
            <n-button
              quaternary
              circle
              size="small"
              :aria-label="t('home.secret_chat.hidden_sessions')"
              :title="t('home.secret_chat.hidden_sessions')"
              @click="emit('openHiddenSessions')">
              <template #icon>
                <n-icon>
                  <svg aria-hidden="true"><use href="#eye-close" /></svg>
                </n-icon>
              </template>
            </n-button>
          </n-badge>
          <n-button
            v-if="showMyRoomsAction"
            quaternary
            circle
            size="small"
            :aria-label="t('room.my_rooms.title')"
            :title="t('room.my_rooms.title')"
            data-test="my-rooms-entry"
            @click="emit('openMyRooms')">
            <template #icon>
              <n-icon>
                <svg aria-hidden="true"><use href="#room" /></svg>
              </n-icon>
            </template>
          </n-button>
          <n-button
            v-if="showJoinAction"
            quaternary
            circle
            size="small"
            :aria-label="t('room.join.title')"
            @click="emit('joinRoom')">
            <template #icon>
              <n-icon>
                <svg aria-hidden="true"><use href="#add-user" /></svg>
              </n-icon>
            </template>
          </n-button>
          <n-button
            v-if="showCreateAction"
            quaternary
            circle
            size="small"
            :aria-label="t('space.create_room')"
            @click="emit('createRoom')">
            <template #icon>
              <n-icon>
                <svg aria-hidden="true"><use href="#plus" /></svg>
              </n-icon>
            </template>
          </n-button>
        </n-flex>
      </n-flex>

      <n-input
        :value="searchKeyword"
        clearable
        class="toolbar-search flex-1 min-w-0"
        :placeholder="t('space.search_sessions_placeholder')"
        :aria-label="t('space.search_sessions_placeholder')"
        @update:value="handleSearchChange"
        @keydown.esc="handleSearchEsc"
        @keydown.enter="handleSearchSubmit">
        <template #prefix>
          <svg class="size-16px color-[--tjg-text-tertiary]" aria-hidden="true">
            <use href="#search"></use>
          </svg>
        </template>
        <template #suffix>
          <button
            type="button"
            class="toolbar-search__global"
            :aria-label="t('search.title')"
            :title="t('search.title')"
            @click="handleGlobalSearch">
            <svg class="size-16px" aria-hidden="true"><use href="#expand" /></svg>
          </button>
        </template>
      </n-input>

      <n-flex :size="4" wrap>
        <n-button
          v-for="filter in filterOptions"
          :key="filter.value"
          :type="sessionEngagementFilter === filter.value ? 'primary' : 'default'"
          :aria-pressed="sessionEngagementFilter === filter.value"
          size="tiny"
          quaternary
          class="message-session-toolbar__filter"
          @click="emit('update:sessionEngagementFilter', filter.value)">
          {{ filter.label }}
        </n-button>
      </n-flex>

      <n-flex :size="4" wrap>
        <n-button
          v-for="filter in typeFilterOptions"
          :key="filter.value"
          :type="sessionTypeFilter === filter.value ? 'primary' : 'default'"
          :aria-pressed="sessionTypeFilter === filter.value"
          size="tiny"
          quaternary
          class="message-session-toolbar__filter message-session-toolbar__filter--type"
          @click="handleTypeFilter(filter.value)">
          {{ filter.label }}
        </n-button>
      </n-flex>
    </n-flex>
    <n-divider class="m-0" />
  </div>
</template>

<script setup lang="ts">
import { useDebounceFn } from '@vueuse/core'
import { NBadge } from 'naive-ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { triggerGlobalSearch } from '@/composables/search/useSearchShortcut'
import {
  WORKBENCH_SESSION_ENGAGEMENT_FILTERS,
  WORKBENCH_SESSION_TYPE_FILTERS,
  type WorkbenchSessionEngagementFilter,
  type WorkbenchSessionSort,
  type WorkbenchSessionTypeFilter
} from '@/router/spaceNavigation'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    searchKeyword: string
    sessionTypeFilter: WorkbenchSessionTypeFilter
    sessionEngagementFilter?: WorkbenchSessionEngagementFilter
    sessionSort: WorkbenchSessionSort
    filteredCount: number
    totalCount: number
    /** 已隐藏（私密）会话数量，>0 时显示入口按钮与角标 */
    hiddenCount?: number
    title?: string
    showCreateAction?: boolean
    showJoinAction?: boolean
    /** 是否显示「发起私聊」入口（桌面消息列表启用） */
    showCreateDmAction?: boolean
    /** 是否显示「我的房间」入口（全量房间列表弹窗） */
    showMyRoomsAction?: boolean
    createButtonText?: string
  }>(),
  {
    sessionEngagementFilter: WORKBENCH_SESSION_ENGAGEMENT_FILTERS.all,
    hiddenCount: 0,
    title: '',
    showCreateAction: false,
    showJoinAction: false,
    showCreateDmAction: false,
    showMyRoomsAction: false
  }
)

const emit = defineEmits<{
  'update:searchKeyword': [value: string]
  'update:sessionTypeFilter': [value: WorkbenchSessionTypeFilter]
  'update:sessionEngagementFilter': [value: WorkbenchSessionEngagementFilter]
  'update:sessionSort': [value: WorkbenchSessionSort]
  createRoom: []
  createDm: []
  joinRoom: []
  searchSubmit: []
  openHiddenSessions: []
  openMyRooms: []
}>()

const filterOptions = computed(() => [
  { value: WORKBENCH_SESSION_ENGAGEMENT_FILTERS.all, label: t('space.engagement_all') },
  { value: WORKBENCH_SESSION_ENGAGEMENT_FILTERS.unread, label: t('space.engagement_unread') },
  { value: WORKBENCH_SESSION_ENGAGEMENT_FILTERS.mention, label: t('space.engagement_mention') }
])

// 原型对齐项 #1：补「群聊 / 单人」类型过滤（sessionTypeFilter 维度，此前仅定义未渲染）
const typeFilterOptions = computed(() => [
  { value: WORKBENCH_SESSION_TYPE_FILTERS.group, label: t('space.type_group') },
  { value: WORKBENCH_SESSION_TYPE_FILTERS.single, label: t('space.type_single') }
])

// 再次点击已激活的类型按钮则重置为 all（toggle 语义）
const handleTypeFilter = (value: WorkbenchSessionTypeFilter) => {
  emit('update:sessionTypeFilter', props.sessionTypeFilter === value ? WORKBENCH_SESSION_TYPE_FILTERS.all : value)
}

const resolvedTitle = computed(() => props.title || t('home.action.message_short_title'))

const showSummaryBadge = computed(() => {
  return props.totalCount > 0 && props.filteredCount !== props.totalCount
})

// 阶段 9：300ms 防抖触发内联过滤（需求文档 3.3.6）
const debouncedEmitSearch = useDebounceFn((value: string) => emit('update:searchKeyword', value), 300)

const handleSearchChange = (value: string) => {
  debouncedEmitSearch(value)
}

// 阶段 9：Esc 清空搜索框并失焦
const handleSearchEsc = () => {
  emit('update:searchKeyword', '')
}

// P2：Enter 提交搜索 — 由父组件决定打开首个匹配结果
const handleSearchSubmit = () => {
  emit('searchSubmit')
}

// 阶段 9：点击全局搜索按钮，携带当前关键词跳转 /search
const handleGlobalSearch = () => {
  triggerGlobalSearch(props.searchKeyword)
}
</script>

<style scoped lang="scss">
.message-session-toolbar {
  background: var(--tjg-surface-panel);
}

.message-session-toolbar__content {
  padding: 12px;
}

.message-session-toolbar__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--tjg-text-primary);
}

.message-session-toolbar__summary {
  font-size: 12px;
  color: var(--tjg-text-tertiary);
}

/* 阶段 9：搜索栏规范（需求文档 3.3.6）—— 高度 40px，圆角 8px，背景 --tjg-surface-search */
.toolbar-search {
  border-radius: 8px;

  :deep(.n-input) {
    --n-height: 40px;
    --n-font-size: 14px;
    --n-border-radius: 8px;
    background: var(--tjg-surface-search);
  }

  :deep(.n-input__input-el) {
    font-size: 14px;
  }
}

.toolbar-search__global {
  background: transparent;
  border: 0;
  border-radius: 4px;
  color: var(--tjg-text-tertiary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  transition:
    background-color var(--tjg-motion-duration-fast) var(--tjg-motion-ease-standard),
    color var(--tjg-motion-duration-fast) var(--tjg-motion-ease-standard);

  &:hover {
    background: var(--tjg-surface-list-hover);
    color: var(--tjg-text-primary);
  }
}

.message-session-toolbar__filter {
  border-radius: 999px;
}
</style>
