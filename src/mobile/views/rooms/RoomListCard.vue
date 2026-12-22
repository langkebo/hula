<template>
  <div v-if="room.isInvite" :data-testid="`mobile-room-invite-${room.roomId}`">
    <MobileRoomCard
      :item="room"
      :summary-text="t('mobile_rooms.invite_prompt')"
      :time-label="formatRoomActiveTime(room.activeTime, t('menu.yesterday'))"
      :members-label="t('mobile_rooms.members')"
      :encrypted-label="t('mobile_rooms.encrypted')"
      @click="emit('select', room)" />
    <div class="flex items-center justify-end gap-8px px-16px pb-12px">
      <van-button
        size="small"
        round
        plain
        :data-testid="`mobile-room-invite-reject-${room.roomId}`"
        @click="emit('reject', room.roomId)">
        {{ t('mobile_rooms.invite_reject') }}
      </van-button>
      <van-button
        size="small"
        round
        type="primary"
        :data-testid="`mobile-room-invite-accept-${room.roomId}`"
        @click="emit('accept', room.roomId)">
        {{ t('mobile_rooms.invite_accept') }}
      </van-button>
    </div>
  </div>
  <van-swipe-cell v-else>
    <MobileRoomCard
      :item="room"
      :summary-text="room.summary || t('mobile_rooms.no_message')"
      :time-label="formatRoomActiveTime(room.activeTime, t('menu.yesterday'))"
      :members-label="t('mobile_rooms.members')"
      :encrypted-label="t('mobile_rooms.encrypted')"
      @click="emit('select', room)" />
    <template #right>
      <van-button square type="danger" class="h-full" @click="emit('leave', room.roomId)">
        {{ t('mobile_rooms.leave_room') }}
      </van-button>
    </template>
  </van-swipe-cell>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import MobileRoomCard from '@/mobile/components/rooms/MobileRoomCard.vue'
import { formatRoomActiveTime, type RoomCardModel } from '@/mobile/views/rooms/roomListModel'

defineOptions({
  name: 'RoomListCard'
})

defineProps<{
  room: RoomCardModel
}>()

const emit = defineEmits<{
  select: [room: RoomCardModel]
  leave: [roomId: string]
  accept: [roomId: string]
  reject: [roomId: string]
}>()

const { t } = useI18n()
</script>
