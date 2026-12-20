<template>
  <van-cell-group :title="t('setting.encryption.key_backup')" inset>
    <van-cell
      :title="t('setting.encryption.enable_backup')"
      :label="t('setting.encryption.enable_backup_desc')"
      is-link
      @click="emit('setup')">
      <template #right-icon>
        <van-button v-if="!backupEnabled" type="primary" size="small">
          {{ t('setting.encryption.setup_backup') }}
        </van-button>
        <van-button v-else type="default" size="small">
          {{ t('setting.encryption.manage_backup') }}
        </van-button>
      </template>
    </van-cell>

    <van-cell
      v-if="backupEnabled"
      :title="t('setting.encryption.restore_backup')"
      :label="t('setting.encryption.restore_backup_desc')"
      is-link
      @click="emit('restore')" />
  </van-cell-group>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{
  backupEnabled: boolean
}>()

const emit = defineEmits<{
  setup: []
  restore: []
}>()

const { t } = useI18n()
</script>
