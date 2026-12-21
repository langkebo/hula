<template>
  <div class="min-w-0 cursor-default select-none flex-1 flex flex-col bg-[--right-bg-color] overflow-hidden">
    <!-- 内容头部 -->
    <div class="flex-shrink-0 px-20px py-16px border-b border-solid border-[--tjg-border-default]">
      <div class="flex items-center justify-between gap-32px">
        <n-flex vertical class="flex-shrink-0">
          <h2 class="text-[length:var(--tjg-font-size-xl)] font-600 text-[--tjg-text-primary] m-0">
            {{ getContentTitle() }}
          </h2>
          <p class="text-[length:var(--tjg-font-size-base)] text-[--tjg-text-secondary] opacity-60 m-0 mt-4px">
            {{ getContentSubtitle() }}
          </p>
        </n-flex>

        <div class="flex items-center gap-12px">
          <!-- 上传入口：选择目标会话后上传文件 -->
          <div class="flex items-center gap-8px" data-testid="file-manager-upload-toolbar">
            <n-select
              v-model:value="uploadTargetRoomId"
              :options="uploadTargetOptions"
              :loading="uploadTargetsLoading"
              :placeholder="t('fileManager.upload.targetPlaceholder')"
              :aria-label="t('fileManager.upload.targetLabel')"
              size="small"
              filterable
              class="w-[180px]" />
            <n-button
              :loading="uploading"
              :disabled="!uploadTargetRoomId || uploading"
              size="small"
              type="primary"
              secondary
              data-testid="file-manager-upload-button"
              @click="triggerUpload">
              <template #icon>
                <svg class="size-14px" aria-hidden="true">
                  <use href="#add"></use>
                </svg>
              </template>
              {{ uploading ? t('fileManager.upload.uploading') : t('fileManager.upload.button') }}
            </n-button>
            <input
              ref="uploadInputRef"
              type="file"
              class="hidden"
              data-testid="file-manager-upload-input"
              @change="handleUploadChange" />
          </div>

          <!-- 搜索框 -->
          <n-input
            v-model:value="fileSearchKeyword"
            :placeholder="getFileSearchPlaceholder()"
            :input-props="{ spellcheck: false }"
            clearable
            spellCheck="false"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            size="small"
            class="w-[200px] rounded-[var(--tjg-radius-md)] border-(solid 1px [--tjg-border-default])">
            <template #prefix>
              <svg class="size-16px text-[--tjg-text-secondary] opacity-60" aria-hidden="true">
                <use href="#search"></use>
              </svg>
            </template>
          </n-input>
        </div>
      </div>
    </div>

    <!-- 文件列表区域 -->
    <div class="relative overflow-hidden flex-1">
      <!-- 加载失败：给出原因与重试入口，避免静默空白 -->
      <EmptyState v-if="loadError" :icon="'mdi:alert-circle-outline'" :title="loadError">
        <template #actions>
          <n-button type="primary" secondary size="small" @click="retryLoad">
            {{ t('fileManager.common.retry') }}
          </n-button>
        </template>
      </EmptyState>

      <!-- 首次加载 -->
      <div v-else-if="loading && displayedTimeGroupedFiles.length === 0" class="flex-center h-200px">
        <n-spin size="small" />
      </div>

      <!-- 文件列表 -->
      <n-scrollbar v-else-if="displayedTimeGroupedFiles.length > 0">
        <div class="p-20px flex flex-col gap-24px">
          <!-- 时间分组 -->
          <div v-for="timeGroup in displayedTimeGroupedFiles" :key="timeGroup.date" class="flex flex-col gap-12px">
            <div class="time-group">
              <span class="text-[length:var(--tjg-font-size-base)] font-600">
                {{ formatGroupDate(timeGroup.date) }}
              </span>
              <span class="text-[length:var(--tjg-font-size-sm)]">
                {{ t('fileManager.list.fileCount', { count: timeGroup.files.length }) }}
              </span>
            </div>
            <!-- 文件列表 -->
            <div class="flex flex-col gap-15px">
              <ContextMenu
                v-for="file in timeGroup.files"
                :key="file.id"
                :menu="fileContextMenu"
                :content="file"
                class="flex flex-col gap-8px"
                @select="handleFileMenuSelect($event, file)">
                <File :body="convertToFileBody(file)" :search-keyword="fileSearchKeyword" />
                <!-- 文件元信息 -->
                <div class="file-meta-info">
                  <div class="flex-center gap-4px">
                    <p>{{ t('fileManager.list.meta.from') }}</p>
                    <p class="file-sender">{{ file.sender?.id ? getUserDisplayName(file.sender.id) : '' }}</p>
                  </div>
                  <p class="opacity-80">{{ file.uploadTime || t('fileManager.time.unknown') }}</p>
                </div>
              </ContextMenu>
            </div>
          </div>
        </div>
      </n-scrollbar>

      <!-- 空状态 -->
      <EmptyState v-else :icon="getEmptyStateIcon()" :title="getEmptyStateTitle()">
        <template #actions>
          <n-button v-if="hasActiveSearch" @click="clearSearch" secondary type="primary" size="small">
            {{ t('fileManager.search.clear') }}
          </n-button>

          <n-button v-if="selectedUser" @click="clearUserFilter" ghost type="primary" size="small">
            {{ t('fileManager.search.showAllUsers') }}
          </n-button>
        </template>
      </EmptyState>
    </div>
  </div>
</template>

<script setup lang="ts">
import { sumBy } from 'es-toolkit'
import { useI18n } from 'vue-i18n'
import ContextMenu from '@/components/common/ContextMenu.vue'
import { useDownload } from '@/composables/common/useDownload'
import { useGroupStore } from '@/stores/domains/chat/group'
import { saveFileAttachmentAs, saveVideoAttachmentAs } from '@/utils/AttachmentSaver'
import { createLogger } from '@/utils/Logger'
import EmptyState from './FileManagerEmptyState.vue'
import {
  type FileItem,
  matchesFileByKeyword,
  type TimeGroup,
  type User,
  useFileContentDisplay
} from './useFileContentDisplay'
import { useFileManagerUpload } from './useFileManagerUpload'

const logger = createLogger('FileContent')

type FileManagerState = {
  timeGroupedFiles: Ref<TimeGroup[]>
  loading: Ref<boolean>
  loadError: Ref<string>
  searchKeyword: Ref<string>
  activeNavigation: Ref<string>
  selectedUser: Ref<string>
  selectedRoom: Ref<string>
  userList: Ref<User[]>
  setSearchKeyword: (keyword: string) => void
  setSelectedUser: (userId: string) => void
  retryLoad: () => Promise<void>
}

const groupStore = useGroupStore()
const { t } = useI18n()
const fileManagerState = inject<FileManagerState>('fileManagerState')!
const {
  timeGroupedFiles,
  loading,
  loadError,
  searchKeyword,
  activeNavigation,
  selectedUser,
  selectedRoom,
  userList,
  setSearchKeyword,
  setSelectedUser,
  retryLoad
} = fileManagerState

const uploadInputRef = useTemplateRef<HTMLInputElement>('uploadInputRef')

const {
  uploading,
  targetsLoading: uploadTargetsLoading,
  targetRoomId: uploadTargetRoomId,
  targetOptions: uploadTargetOptions,
  loadUploadTargets,
  triggerUpload,
  handleUploadChange
} = useFileManagerUpload({ selectedRoom, retryLoad, uploadInputRef })

onMounted(() => {
  void loadUploadTargets()
})

const fileSearchKeyword = computed({
  get: () => searchKeyword.value,
  set: (value: string) => {
    if (value === searchKeyword.value) {
      return
    }
    setSearchKeyword(value)
  }
})

const normalizedFileSearchKeyword = computed(() => fileSearchKeyword.value.trim().toLowerCase())
const hasActiveSearch = computed(() => normalizedFileSearchKeyword.value.length > 0)

// 过滤显示的时间分组文件
const displayedTimeGroupedFiles = computed(() => {
  const keyword = normalizedFileSearchKeyword.value
  if (!keyword) {
    return timeGroupedFiles.value
  }

  return timeGroupedFiles.value
    .map((group) => {
      const matchedFiles = group.files.filter((file: FileItem) => matchesFileByKeyword(file, keyword))
      if (matchedFiles.length === 0) {
        return null
      }

      const filteredGroup: TimeGroup = {
        ...group,
        files: matchedFiles
      }

      return filteredGroup
    })
    .filter((group): group is TimeGroup => group !== null)
})

// 计算过滤后的文件总数
const totalDisplayedFiles = computed(() => sumBy(displayedTimeGroupedFiles.value, (group) => group.files.length))

const { downloadFile } = useDownload()

const fileContextMenu = computed<OPT.RightMenu<FileItem>[]>(() => [
  {
    label: t('menu.save_as'),
    icon: 'Importing',
    click: async (targetFile: FileItem) => {
      const downloadUrl = targetFile.downloadUrl || targetFile.url
      const defaultName = targetFile.fileName ? String(targetFile.fileName) : undefined
      const isVideo = targetFile.fileType === 'video'
      const saveParams = {
        ...(downloadUrl ? { url: downloadUrl } : {}),
        downloadFile,
        ...(defaultName ? { defaultFileName: defaultName } : {}),
        successMessage: isVideo
          ? t('fileManager.notifications.saveVideoSuccess')
          : t('fileManager.notifications.saveFileSuccess'),
        errorMessage: isVideo
          ? t('fileManager.notifications.saveVideoFail')
          : t('fileManager.notifications.saveFileFail')
      }
      try {
        if (isVideo) {
          await saveVideoAttachmentAs(saveParams)
        } else {
          await saveFileAttachmentAs(saveParams)
        }
      } catch (error) {
        logger.error('Failed to save file as:', error)
      }
    }
  }
])

const handleFileMenuSelect = async (menuItem: OPT.RightMenu<FileItem>, file: FileItem) => {
  if (typeof menuItem.click !== 'function') {
    return
  }

  try {
    await menuItem.click(file)
  } catch (error) {
    logger.error('Failed to execute file menu action:', error)
  }
}

// 根据 uid 获取用户显示名称
const getUserDisplayName = (uid: string) => {
  const groupName = groupStore.getUserDisplayName(uid)
  if (groupName) {
    return groupName
  }
  return t('fileManager.common.unknownUser')
}

// 格式化时间分组标题：后端只返回机器可读日期，展示文案在前端按语言格式化
const {
  formatGroupDate,
  getFileSearchPlaceholder,
  getContentTitle,
  getContentSubtitle,
  getEmptyStateIcon,
  getEmptyStateTitle,
  convertToFileBody
} = useFileContentDisplay({
  activeNavigation,
  selectedUser,
  userList,
  fileSearchKeyword,
  hasActiveSearch,
  totalDisplayedFiles
})

// 清除搜索
const clearSearch = () => {
  setSearchKeyword('')
}

// 清除用户筛选
const clearUserFilter = () => {
  setSelectedUser('')
}
</script>

<style scoped lang="scss">
.time-group {
  @apply sticky top-10px z-10 flex items-center justify-between p-12px rounded-[var(--tjg-radius-md)] text-[--tjg-text-primary] bg-[--time-group-bg] backdrop-blur-md;
}

.file-meta-info {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 4px;
  font-size: 12px;
  color: var(--tjg-text-tertiary);
}

.file-sender {
  color: var(--tjg-color-primary-500);
  cursor: pointer;

  &:hover {
    text-decoration: underline;
  }
}
</style>
