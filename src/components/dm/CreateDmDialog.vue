<template>
  <BaseRightDrawer v-model:show="visible" :title="t('dm.create.title')">
    <n-flex vertical :size="16">
      <n-input
        v-model:value="searchValue"
        :placeholder="t('dm.create.placeholder')"
        size="large"
        clearable
        @keydown.enter="handleSearch">
        <template #prefix>
          <n-icon>
            <svg class="icon" aria-hidden="true"><use href="#search" /></svg>
          </n-icon>
        </template>
      </n-input>

      <n-checkbox v-model:checked="encrypted" :disabled="isPrivate">
        <n-flex align="center" :size="4">
          <n-icon size="16">
            <svg aria-hidden="true"><use href="#lock" /></svg>
          </n-icon>
          <span>{{ t('dm.create.encrypted') }}</span>
        </n-flex>
      </n-checkbox>

      <n-checkbox v-model:checked="isPrivate" :disabled="!selectedIsFriend">
        <n-flex align="center" :size="4">
          <n-icon size="16">
            <svg aria-hidden="true"><use href="#eye-close" /></svg>
          </n-icon>
          <span>{{ t('dm.create.private') }}</span>
        </n-flex>
      </n-checkbox>
      <span v-if="searchResult && !selectedIsFriend" class="text-[length:var(--tjg-font-size-sm)] text-gray-500">
        {{ t('dm.create.private_hint') }}
      </span>

      <n-spin :show="loading">
        <div v-if="searchResult" class="search-result">
          <n-flex align="center" :size="12">
            <n-avatar
              :size="56"
              :src="AvatarUtils.getAvatarUrl(searchResult.avatarUrl)"
              fallback-src="/logo.png"
              round />
            <n-flex vertical :size="4" class="flex-1">
              <span class="text-[length:var(--tjg-font-size-lg)] font-medium">
                {{ searchResult.displayName || searchResult.userId }}
              </span>
              <span class="text-[length:var(--tjg-font-size-sm)] text-gray-500">{{ searchResult.userId }}</span>
            </n-flex>
          </n-flex>

          <n-divider class="my-12px" />

          <n-flex justify="end" :size="12">
            <n-button @click="handleCancel">{{ t('common.cancel') }}</n-button>
            <n-button type="primary" :loading="creating" @click="handleCreate">
              {{ t('dm.create.action') }}
            </n-button>
          </n-flex>
        </div>

        <div v-else-if="searchFailed" data-test="dm-search-error">
          <ErrorState compact :title="t('common.load_failed')" :retry-text="t('common.retry')" @retry="handleSearch" />
        </div>

        <n-empty v-else-if="hasSearched" :description="t('dm.create.not_found')" />

        <div v-else class="search-hint">
          <n-icon size="48" color="var(--tjg-text-quaternary)">
            <svg aria-hidden="true"><use href="#search" /></svg>
          </n-icon>
          <span class="text-[length:var(--tjg-font-size-base)] text-gray-400">{{ t('dm.create.hint') }}</span>
        </div>
      </n-spin>

      <n-divider class="m-0" />

      <n-flex vertical :size="8">
        <span class="text-[length:var(--tjg-font-size-sm)] text-gray-500">{{ t('dm.create.recent_contacts') }}</span>
        <n-scrollbar class="max-h-200px">
          <EmptyState v-if="isEmptyRecentContacts" compact :description="t('dm.create.no_recent')" />
          <div v-else class="recent-list">
            <div
              v-for="contact in recentContacts"
              :key="contact.userId"
              class="recent-item"
              @click="handleSelectContact(contact)">
              <n-flex align="center" :size="8">
                <n-avatar
                  :size="32"
                  :src="AvatarUtils.getAvatarUrl(contact.avatarUrl)"
                  fallback-src="/logo.png"
                  round />
                <span class="text-[length:var(--tjg-font-size-base)] truncate">
                  {{ contact.displayName || contact.userId }}
                </span>
              </n-flex>
            </div>
          </div>
        </n-scrollbar>
      </n-flex>
    </n-flex>
  </BaseRightDrawer>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import BaseRightDrawer from '@/components/common/BaseRightDrawer.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import ErrorState from '@/components/common/ErrorState.vue'
import { useCreateDirectChat } from '@/composables/chat/useCreateDirectChat'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { matrixFriendService } from '@/services/matrix/friends/MatrixFriendService'
import { loadDmPrivacyPreferences, resolveDmEncryption } from '@/services/matrix/user/dmPrivacyPreferences'
import { type MatrixContact, useContactStore } from '@/stores/domains/chat/contacts'
import { AvatarUtils } from '@/utils/AvatarUtils'

const { t } = useI18n()
const { showFeedback } = useActionFeedback()
const { createDirectChat } = useCreateDirectChat()
const contactStore = useContactStore()

const visible = defineModel<boolean>('show', { default: false })
const props = defineProps<{
  /** 从好友入口打开时预选的联系人 */
  initialContact?: MatrixContact | null
}>()
const emit = defineEmits<(e: 'created', roomId: string) => void>()

const searchValue = ref('')
const searchResult = ref<MatrixContact | null>(null)
// 检索失败不能落成「未找到用户」：那会把读失败显示成查无此人
const searchFailed = ref(false)
const encrypted = ref(false)
const isPrivate = ref(false)
const selectedIsFriend = ref(false)
const loading = ref(false)
const creating = ref(false)
const hasSearched = ref(false)
let friendCheckToken = 0

// 私密房间必须加密（服务端固定写 m.room.encryption），勾选私密时锁定加密。
watch(isPrivate, (val) => {
  if (val) encrypted.value = true
})

const defaultEncrypted = () => resolveDmEncryption(undefined, loadDmPrivacyPreferences())

const refreshFriendState = async (contact: MatrixContact | null) => {
  const token = ++friendCheckToken
  selectedIsFriend.value = false
  isPrivate.value = false
  if (!contact) return
  try {
    const isFriend = await matrixFriendService.isFriend(contact.userId)
    if (token !== friendCheckToken) return
    selectedIsFriend.value = isFriend
  } catch {
    if (token !== friendCheckToken) return
    selectedIsFriend.value = false
  }
}

const recentContacts = computed(() => {
  return contactStore.contactsList.slice(0, 10)
})

const isEmptyRecentContacts = computed(() => recentContacts.value.length === 0)

const handleSearch = async () => {
  const userId = searchValue.value.trim()
  if (!userId) return

  loading.value = true
  hasSearched.value = true
  searchFailed.value = false

  try {
    const profile = await contactStore.getUserProfile(userId)
    searchResult.value = profile
    await refreshFriendState(profile)
  } catch {
    searchResult.value = null
    searchFailed.value = true
    await refreshFriendState(null)
  } finally {
    loading.value = false
  }
}

const handleSelectContact = (contact: MatrixContact) => {
  searchResult.value = contact
  searchValue.value = contact.userId
  void refreshFriendState(contact)
}

const handleCreate = async () => {
  if (!searchResult.value) return

  creating.value = true
  try {
    const roomId = await createDirectChat(searchResult.value.userId, {
      isPrivate: isPrivate.value && selectedIsFriend.value,
      isFriend: selectedIsFriend.value,
      encrypted: encrypted.value
    })
    if (roomId) {
      emit('created', roomId)
      visible.value = false
      resetForm()
    }
  } catch (err) {
    showFeedback(t('dm.create.error'), 'error')
  } finally {
    creating.value = false
  }
}

const handleCancel = () => {
  visible.value = false
  resetForm()
}

const applyPreset = () => {
  const contact = props.initialContact
  if (!contact) return
  searchResult.value = contact
  searchValue.value = contact.userId
  void refreshFriendState(contact)
}

const resetForm = () => {
  friendCheckToken += 1
  searchValue.value = ''
  searchResult.value = null
  searchFailed.value = false
  encrypted.value = defaultEncrypted()
  isPrivate.value = false
  selectedIsFriend.value = false
  hasSearched.value = false
}

resetForm()

watch(
  visible,
  (val) => {
    if (val) {
      resetForm()
      applyPreset()
    } else {
      resetForm()
    }
  },
  { immediate: true }
)
</script>

<style scoped lang="scss">
.create-dm-dialog {
  :deep(.n-card-header) {
    padding: 16px 20px;
  }

  :deep(.n-card__content) {
    padding: 16px 20px 20px;
  }
}

.search-result {
  padding: 12px;
  border-radius: 8px;
  background: var(--tjg-surface-panel);
  border: 1px solid var(--tjg-border-default);
}

.search-hint {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px 0;
}

.recent-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.recent-item {
  padding: 8px 12px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color var(--tjg-motion-duration-normal);

  &:hover {
    background: var(--tjg-surface-list-hover);
  }
}
</style>
