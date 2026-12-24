<template>
  <AutoFixHeightPage :show-footer="false">
    <template #header>
      <HeaderBar :isOfficial="false" border :hidden-right="true" :room-name="t('mobile_mymessage.title')" />
    </template>

    <template #container>
      <div class="flex flex-col overflow-auto h-full relative">
        <div class="flex flex-col p-[10px_20px_0px_20px] gap-20px">
          <van-tabs v-model:active="activeTab" type="card" class="my-messages-tabs">
            <van-tab v-for="item in tabOptions" :key="item.name" :name="item.name" :title="item.tab">
              <MobileApplyList :close-header="true" :type="item.type" />
            </van-tab>
          </van-tabs>
        </div>
      </div>
    </template>
  </AutoFixHeightPage>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const activeTab = ref('friend-message')

const tabOptions = computed(() => [
  {
    tab: t('mobile_mymessage.tab.friend_messages'),
    name: 'friend-message',
    type: 'friend' as const
  },
  {
    tab: t('mobile_mymessage.tab.group_messages'),
    name: 'group-message',
    type: 'group' as const
  }
])
</script>

<style scoped lang="scss">
:deep(.van-tabs__nav--card) {
  border-radius: 8px;
  overflow: hidden;
}
</style>
