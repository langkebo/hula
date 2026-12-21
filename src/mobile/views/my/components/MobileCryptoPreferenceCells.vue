<template>
  <van-cell
    :title="t('setting.encryption.trust_cross_signed_devices_label')"
    :label="t('setting.encryption.trust_cross_signed_devices_desc')">
    <template #right-icon>
      <van-switch
        data-test="trust-cross-signed-switch"
        :model-value="trustCrossSignedDevices"
        size="20px"
        @update:model-value="setTrustCrossSignedDevices" />
    </template>
  </van-cell>
  <van-cell
    :title="t('setting.encryption.dehydrated_device_auto_maintenance_label')"
    :label="t('setting.encryption.dehydrated_device_auto_maintenance_desc')">
    <template #right-icon>
      <van-switch
        data-test="dehydrated-auto-maintenance-switch"
        :model-value="dehydratedDeviceAutoMaintenance"
        size="20px"
        @update:model-value="handleDehydratedAutoMaintenanceChange" />
    </template>
  </van-cell>
</template>

<script setup lang="ts">
import { showToast } from 'vant'
import { useI18n } from 'vue-i18n'
import { useCryptoUserPreferences } from '@/composables/encryption/useCryptoUserPreferences'

const { t } = useI18n()
const {
  trustCrossSignedDevices,
  dehydratedDeviceAutoMaintenance,
  setTrustCrossSignedDevices,
  setDehydratedDeviceAutoMaintenance
} = useCryptoUserPreferences()

async function handleDehydratedAutoMaintenanceChange(value: boolean) {
  const applied = await setDehydratedDeviceAutoMaintenance(value)
  if (!applied && value) {
    showToast(t('setting.encryption.dehydrated_device_auto_maintenance_failed'))
  }
}
</script>
