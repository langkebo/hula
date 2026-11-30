<template>
  <n-drawer :show="show" placement="right" :width="380" @update:show="emit('update:show', $event)">
    <n-drawer-content :title="t('setting.sessions.rename_device_title')" closable>
      <n-form>
        <n-form-item :label="t('setting.sessions.device_name')">
          <n-input
            :value="name"
            :placeholder="t('setting.sessions.device_name_placeholder')"
            @update:value="emit('update:name', $event)" />
        </n-form-item>
      </n-form>
      <template #footer>
        <div class="flex justify-end gap-12px">
          <n-button @click="emit('update:show', false)">{{ t('setting.common.cancel') }}</n-button>
          <n-button type="primary" @click="emit('confirm')" :loading="renaming">
            {{ t('setting.common.confirm') }}
          </n-button>
        </div>
      </template>
    </n-drawer-content>
  </n-drawer>
</template>

<script setup lang="ts">
import { NButton, NDrawer, NDrawerContent, NForm, NFormItem, NInput } from 'naive-ui'
import { useI18n } from 'vue-i18n'

defineOptions({
  name: 'SessionSettingsRenameDrawer'
})

defineProps<{
  show: boolean
  name: string
  renaming: boolean
}>()

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void
  (e: 'update:name', value: string): void
  (e: 'confirm'): void
}>()

const { t } = useI18n()
</script>
