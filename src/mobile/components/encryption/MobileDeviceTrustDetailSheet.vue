<template>
  <van-action-sheet v-model:show="show" :title="(device?.displayName || device?.deviceId) ?? ''">
    <div class="device-detail-sheet">
      <van-cell-group>
        <van-cell
          :title="t('setting.encryption.device_id')"
          v-bind="device?.deviceId !== undefined ? { value: device.deviceId } : {}" />
        <van-cell
          :title="t('encryption.device_trust.current_device')"
          :value="device?.deviceId === currentDeviceId ? t('encryption.device_trust.current_device') : ''" />
        <van-cell :title="t('encryption.device_trust.verified')" :value="trustStateLabel" />
      </van-cell-group>

      <div class="device-actions-sheet">
        <van-button v-if="canVerify" type="primary" block @click="emit('verify')">
          {{ t('setting.encryption.verify') }}
        </van-button>
        <van-button v-if="device && !device.isVerified" type="primary" block @click="emit('trust')">
          {{ t('mobile_devices.trust_local_only') }}
        </van-button>
        <van-button v-if="device && device.isVerified" type="warning" block @click="emit('untrust')">
          {{ t('encryption.device_trust.untrust') }}
        </van-button>
        <van-button v-if="device && !device.isBlocked" type="danger" block @click="emit('block')">
          {{ t('encryption.device_trust.block') }}
        </van-button>
        <van-button v-if="device && device.isBlocked" type="success" block @click="emit('unblock')">
          {{ t('encryption.device_trust.unblock') }}
        </van-button>
      </div>
    </div>
  </van-action-sheet>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { DeviceTrustInfo } from '@/composables/encryption/useDeviceTrust'

defineProps<{
  device: DeviceTrustInfo | null
  currentDeviceId: string
  canVerify: boolean
  trustStateLabel: string
}>()

const show = defineModel<boolean>('show', { required: true })

const emit = defineEmits<{
  verify: []
  trust: []
  untrust: []
  block: []
  unblock: []
}>()

const { t } = useI18n()
</script>

<style scoped lang="scss">
.device-detail-sheet {
  padding: 16px;

  .device-actions-sheet {
    margin-top: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
}
</style>
