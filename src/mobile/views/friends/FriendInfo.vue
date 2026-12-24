<template>
  <AutoFixHeightPage :show-footer="false">
    <template #header>
      <HeaderBar
        :isOfficial="false"
        :hidden-right="true"
        :enable-default-background="false"
        :enable-shadow="false"
        :room-name="t('mobile_contact.friend_info.title')" />
    </template>

    <template #container>
      <div class="flex flex-col overflow-auto h-full">
        <PersonalInfo :is-my-page="isMyPage" :is-show="isShow"></PersonalInfo>

        <div class="top-0 flex-1 flex w-full border-[--tjg-color-primary-500] border-1">
          <div ref="measureRef" class="h-full w-full absolute top-0 z-0"></div>

          <div
            :ref="(el) => (scrollContainer = el as HTMLElement)"
            :style="{ height: tabHeight + 'px' }"
            class="w-full z-1 overflow-y-auto absolute z-3">
            <div class="custom-rounded flex px-24px flex-col gap-4 z-1 p-10px mt-4 shadow">
              <div :style="{ height: tabHeight - 10 + 'px' }" class="flex flex-col">
                <van-tabs v-model:active="activeTab" animated>
                  <van-tab :title="t('mobile_contact.friend_info.basic_info')">
                    <div class="py-20px">
                      <div class="rounded-8px overflow-hidden border border-gray-200">
                        <div class="flex items-center px-16px py-12px border-b border-gray-200">
                          <span class="text-14px text-[--tjg-text-secondary] w-80px">
                            {{ t('mobile_contact.friend_info.user_id') }}
                          </span>
                          <span class="text-14px">{{ uid }}</span>
                        </div>
                        <div class="flex items-center px-16px py-12px">
                          <span class="text-14px text-[--tjg-text-secondary] w-80px">
                            {{ t('mobile_contact.friend_info.user_name') }}
                          </span>
                          <span v-if="profileLoadFailed" class="text-14px text-[--tjg-text-tertiary]">
                            {{ t('mobile_contact.friend_info.load_failed') }}
                          </span>
                          <span v-else class="text-14px">
                            {{ targetDisplayName || t('mobile_contact.friend_info.unknown') }}
                          </span>
                          <van-button
                            v-if="profileLoadFailed"
                            size="mini"
                            plain
                            type="primary"
                            class="ml-8px"
                            data-test="friend-profile-retry"
                            @click="loadTargetProfile">
                            {{ t('common.retry') }}
                          </van-button>
                        </div>
                      </div>

                      <!-- K-80：好友资料页提供屏蔽 / 解除屏蔽入口，与桌面右键菜单一致 -->
                      <div v-if="contact" class="mt-16px">
                        <van-button
                          block
                          :type="isBlocked ? 'primary' : 'danger'"
                          :plain="isBlocked"
                          :loading="togglingBlock"
                          :disabled="togglingBlock"
                          data-test="friend-block-toggle"
                          @click="handleToggleBlock">
                          {{ isBlocked ? t('friend.context.unblock') : t('friend.context.set_blocked') }}
                        </van-button>
                      </div>
                    </div>
                  </van-tab>
                  <van-tab :title="t('mobile_contact.friend_info.moments')">
                    <div class="py-20px text-center">
                      <van-empty :description="t('mobile_contact.friend_info.no_moments')">
                        <template #description>
                          <span class="text-12px text-[--tjg-text-tertiary]">
                            {{ t('mobile_contact.friend_info.moments_unsupported') }}
                          </span>
                        </template>
                      </van-empty>
                    </div>
                  </van-tab>
                </van-tabs>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </AutoFixHeightPage>
</template>

<script setup lang="ts">
import { showToast } from 'vant'
import { useI18n } from 'vue-i18n'
import PersonalInfo from '#/components/my/PersonalInfo.vue'
import { profileService } from '@/services/matrix/user/MatrixProfileService'
import { useContactStore } from '@/stores/domains/chat/contacts'
import { getContactDisplayName } from '@/stores/domains/chat/contacts/contactDisplay'
import { useGroupStore } from '@/stores/domains/chat/group'
import { createLogger } from '@/utils/Logger'

const logger = createLogger('MobileFriendInfo')
const { t } = useI18n()
const contactStore = useContactStore()
const groupStore = useGroupStore()

const route = useRoute()
const uid = route.params.uid as string
const isMyPage = ref(false)
const activeTab = ref(0)

/**
 * 资料页展示的是路由 `uid` 对应的用户，绝不能复用当前登录用户。
 * 优先取好友列表（含备注名），其次取群成员缓存，最后按 uid 拉一次 profile。
 */
const remoteDisplayName = ref('')
/** 资料读取失败不能落成「未知」：那会把读不到显示成没有昵称 */
const profileLoadFailed = ref(false)
const contact = computed(() => contactStore.contactsList.find((item) => item.userId === uid) || null)
// 直接读 contactsList：屏蔽/解除屏蔽只在原对象上改 friendStatus（store 用 triggerRef 触发），
// 若依赖 contact.value 会因返回同一对象引用而不通知下游，按钮文案不会在同页翻转。
const isBlocked = computed(
  () => contactStore.contactsList.find((item) => item.userId === uid)?.friendStatus === 'blocked'
)
const togglingBlock = ref(false)

const targetDisplayName = computed(() => {
  if (contact.value) return getContactDisplayName(contact.value)
  const member = groupStore.allUserInfo.find((item) => item.uid === uid)
  return member?.name || remoteDisplayName.value
})

const handleToggleBlock = async (): Promise<void> => {
  if (!contact.value || togglingBlock.value) return
  togglingBlock.value = true
  const nextStatus = isBlocked.value ? 'accepted' : 'blocked'
  try {
    const ok = await contactStore.setFriendStatus(uid, nextStatus)
    const messageKey = ok
      ? nextStatus === 'blocked'
        ? 'friend.detail.block_saved'
        : 'friend.detail.unblock_saved'
      : 'friend.detail.block_error'
    showToast(t(messageKey))
  } finally {
    togglingBlock.value = false
  }
}

const loadTargetProfile = async (): Promise<void> => {
  if (targetDisplayName.value) return
  profileLoadFailed.value = false
  try {
    const profile = await profileService.getProfile(uid)
    remoteDisplayName.value = profile.displayname || ''
  } catch (error) {
    logger.error('Failed to load target profile:', uid, error)
    profileLoadFailed.value = true
  }
}

const isShow = ref(true)
const measureRef = ref<HTMLDivElement>()
const scrollContainer = ref<HTMLElement | null>(null)
const tabHeight = ref(300)

const contentRectObserver = new ResizeObserver((event) => {
  tabHeight.value = event[0].contentRect.height
})

onMounted(() => {
  if (measureRef.value) {
    contentRectObserver.observe(measureRef.value)
  }
  void loadTargetProfile()
})

onUnmounted(() => {
  contentRectObserver.disconnect()
})
</script>

<style lang="scss" scoped>
.custom-rounded {
  border-top-left-radius: var(--tjg-radius-2xl);
  border-top-right-radius: var(--tjg-radius-2xl);
  overflow: hidden;
}
</style>
