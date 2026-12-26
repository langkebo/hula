import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useActionFeedback } from '@/composables/common/useActionFeedback'
import { useMitt } from '@/composables/common/useMitt'
import { useWindow } from '@/composables/common/useWindow'
import { usePrivateRoomActions } from '@/composables/secretChat/usePrivateRoomActions'
import { CallTypeEnum, MittEnum, NotificationTypeEnum, RoomTypeEnum, SessionOperateEnum, UserType } from '@/enums'
import { matrixSessionService } from '@/services/matrix/auth/MatrixSessionService'
import { matrixRoomNotificationService } from '@/services/matrix/notifications/MatrixRoomNotificationService'
import { matrixRoomActionFacade } from '@/services/matrix/room/RoomFacade'
import { useChatSession } from '@/shared/composables/useChatSession'
import type { SessionItem } from '@/stores/domains/chat/chat'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSessionStore } from '@/stores/domains/chat/chat/session'
import { useContactStore } from '@/stores/domains/chat/contacts'
import { useRoomStore } from '@/stores/domains/chat/room'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useGlobalStore } from '@/stores/domains/widget/global'

const msgBoxShow = ref(false)
const shrinkStatus = ref(false)

// 模块级别注册事件监听，避免 hook 被多次调用时重复注册
let isShrinkListenerRegistered = false
const registerShrinkListener = () => {
  if (isShrinkListenerRegistered) return
  isShrinkListenerRegistered = true
  useMitt.on(MittEnum.SHRINK_WINDOW, async (event: unknown) => {
    shrinkStatus.value = event as boolean
  })
}

import { createLogger } from '@/utils/Logger'

const logger = createLogger('Message')

export const useMessage = () => {
  const { t } = useI18n()
  const { showFeedback } = useActionFeedback()
  const { startRtcCall } = useWindow()
  const _globalStore = useGlobalStore()
  const chatStore = useChatStore()
  const sessionStore = useSessionStore()
  const settingStore = useSettingStore()
  const contactStore = useContactStore()
  const roomStore = useRoomStore()
  const { isRoomPrivate, togglePrivateRoom } = usePrivateRoomActions()
  const BOT_ALLOWED_MENU_INDEXES = new Set([0, 1, 2, 3])

  // 确保监听器只注册一次
  registerShrinkListener()

  // 会话操作委托给共享 composable
  const { switchSession, removeSession, preloadChatRoom: _preloadChatRoom } = useChatSession()

  const handleMsgClick = async (item: SessionItem) => {
    msgBoxShow.value = true
    await switchSession(item)
  }

  const preloadChatRoom = _preloadChatRoom

  /**
   * 删除会话（委托给 useChatSession.removeSession）
   * @param roomId 会话信息
   */
  const handleMsgDelete = removeSession

  /** 处理双击事件 */
  const handleMsgDblclick = (item: SessionItem) => {
    if (!settingStore.messageDoubleClickEnabled) return
    logger.debug('双击消息项:', item)
  }

  const menuList = ref<OPT.RightMenu[]>([
    {
      label: () => t('friend.context.voice_call'),
      icon: 'phone',
      visible: (item: SessionItem) => item.type === RoomTypeEnum.SINGLE,
      click: (item: SessionItem) => {
        _globalStore.updateCurrentSessionRoomId(item.roomId)
        void startRtcCall(CallTypeEnum.AUDIO)
      }
    },
    {
      label: () => t('friend.context.video_call'),
      icon: 'video',
      visible: (item: SessionItem) => item.type === RoomTypeEnum.SINGLE,
      click: (item: SessionItem) => {
        _globalStore.updateCurrentSessionRoomId(item.roomId)
        void startRtcCall(CallTypeEnum.VIDEO)
      }
    },
    {
      label: (item: SessionItem) => (item.top ? t('menu.unpin') : t('menu.pin')),
      icon: (item: SessionItem) => (item.top ? 'to-bottom' : 'to-top'),
      click: (item: SessionItem) => {
        const nextTop = !item.top
        const successText = item.top ? t('message.message_menu.unpin_success') : t('message.message_menu.pin_success')
        const failText = item.top ? t('message.message_menu.unpin_fail') : t('message.message_menu.pin_fail')
        matrixSessionService
          .setSessionTop(item.roomId, nextTop)
          .then((ok) => {
            // 服务层捕获异常后返回 false，不能只看 resolve 就更新本地状态并提示成功
            if (!ok) {
              showFeedback(failText, 'error')
              return
            }
            chatStore.updateSession(item.roomId, { top: nextTop })
            showFeedback(successText, 'success')
          })
          .catch(() => {
            showFeedback(failText, 'error')
          })
      }
    },
    {
      label: (item: SessionItem) =>
        roomStore.hasTag(item.roomId, 'm.lowpriority') ? t('menu.remove_low_priority') : t('menu.set_low_priority'),
      icon: 'arrow-down',
      click: (item: SessionItem) => {
        const hasLow = roomStore.hasTag(item.roomId, 'm.lowpriority')
        const action = hasLow
          ? roomStore.removeRoomTag(item.roomId, 'm.lowpriority')
          : roomStore.addRoomTag(item.roomId, 'm.lowpriority')
        action
          .then(() => {
            showFeedback(
              hasLow
                ? t('message.message_menu.remove_low_priority_success')
                : t('message.message_menu.set_low_priority_success'),
              'success'
            )
          })
          .catch(() => {
            showFeedback(
              hasLow
                ? t('message.message_menu.remove_low_priority_fail')
                : t('message.message_menu.set_low_priority_fail'),
              'error'
            )
          })
      }
    },
    {
      label: () => t('menu.copy_account'),
      icon: 'copy',
      click: (item: SessionItem) => {
        navigator.clipboard.writeText(item.account ?? '')
        showFeedback(t('message.message_menu.copy_success', { account: item.account ?? '' }), 'success')
      }
    },
    {
      label: () => t('menu.mark_unread'),
      icon: 'message-unread',
      click: (item: SessionItem) => {
        if (item.unreadCount > 0) {
          showFeedback(t('message.message_menu.mark_unread_already'), 'info')
          return
        }
        // SDK 的 Room.getUnreadNotificationCount 只读 notificationCounts，未解析 m.marked_unread，
        // 写 account data 不会驱动会话角标；这里复用会话未读账本（按账号持久化），重启后仍保留。
        sessionStore.setUnreadCount(item.roomId, 1)
        _globalStore.updateGlobalUnreadCount()
        showFeedback(t('message.message_menu.mark_unread_success'), 'success')
      }
    },
    {
      label: (item: SessionItem) => {
        if (item.type === RoomTypeEnum.GROUP) {
          return t('menu.group_message_setting')
        }

        return item.muteNotification === NotificationTypeEnum.RECEPTION
          ? t('menu.set_do_not_disturb')
          : t('menu.unset_do_not_disturb')
      },
      icon: (item: SessionItem) => {
        if (item.type === RoomTypeEnum.GROUP) {
          return 'peoples-two'
        }
        return item.muteNotification === NotificationTypeEnum.RECEPTION ? 'close-remind' : 'remind'
      },
      children: (item: SessionItem) => {
        if (item.type === RoomTypeEnum.SINGLE) return null

        return [
          {
            label: () => t('menu.allow_notifications'),
            icon: !item.shield && item.muteNotification === NotificationTypeEnum.RECEPTION ? 'check-small' : '',
            click: async () => {
              // 如果当前是屏蔽状态，需要先取消屏蔽
              if (item.shield) {
                await matrixRoomNotificationService.setRoomShield(item.roomId, false)
                chatStore.updateSession(item.roomId, { shield: false })
              }
              await handleNotificationChange(item, NotificationTypeEnum.RECEPTION)
            }
          },
          {
            label: () => t('menu.receive_silently'),
            icon: !item.shield && item.muteNotification === NotificationTypeEnum.NOT_DISTURB ? 'check-small' : '',
            click: async () => {
              // 如果当前是屏蔽状态，需要先取消屏蔽
              if (item.shield) {
                await matrixRoomNotificationService.setRoomShield(item.roomId, false)
                chatStore.updateSession(item.roomId, { shield: false })
              }
              await handleNotificationChange(item, NotificationTypeEnum.NOT_DISTURB)
            }
          },
          {
            label: () => t('menu.block_group_messages'),
            icon: item.shield ? 'check-small' : '',
            click: async () => {
              await matrixRoomNotificationService.setRoomShield(item.roomId, !item.shield)

              // 更新本地会话状态
              chatStore.updateSession(item.roomId, {
                shield: !item.shield
              })

              showFeedback(
                item.shield ? t('message.message_menu.unshield_success') : t('message.message_menu.shield_success'),
                'success'
              )
            }
          }
        ]
      },
      click: async (item: SessionItem) => {
        if (item.type === RoomTypeEnum.GROUP) return // 群聊不执行点击事件

        const newType =
          item.muteNotification === NotificationTypeEnum.RECEPTION
            ? NotificationTypeEnum.NOT_DISTURB
            : NotificationTypeEnum.RECEPTION

        await handleNotificationChange(item, newType)
      }
    }
  ])

  // 房间加密不可逆：桌面入口先弹确认，取消则放弃设为私密
  const confirmEnableEncryption = () =>
    new Promise<boolean>((resolve) => {
      const dialog = window.$dialog
      if (!dialog) {
        resolve(false)
        return
      }
      let settled = false
      const settle = (value: boolean) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      dialog.warning({
        title: t('home.secret_chat.encryption_confirm_title'),
        content: t('home.secret_chat.encryption_confirm_message'),
        positiveText: t('home.secret_chat.encryption_confirm_ok'),
        negativeText: t('home.secret_chat.encryption_confirm_cancel'),
        onPositiveClick: () => settle(true),
        onNegativeClick: () => settle(false),
        onClose: () => settle(false),
        // 遮罩点击（maskClosable 默认 true）与 ESC 都会关闭弹窗，但不会触发 onClose。
        // 不补这两个回调，Promise 永不 settle，调用方会一直挂着。
        onMaskClick: () => settle(false),
        onEsc: () => settle(false)
      })
    })

  const specialMenuList = ref<OPT.RightMenu[]>([
    {
      label: (item: SessionItem) => (item.shield ? t('menu.unblock_user_messages') : t('menu.block_user_messages')),
      icon: (item: SessionItem) => (item.shield ? 'message-success' : 'people-unknown'),
      click: async (item: SessionItem) => {
        await matrixRoomNotificationService.setRoomShield(item.roomId, !item.shield)

        // 更新本地会话状态
        chatStore.updateSession(item.roomId, {
          shield: !item.shield
        })

        showFeedback(
          item.shield ? t('message.message_menu.unshield_success') : t('message.message_menu.shield_success'),
          'success'
        )
      },
      // 只在单聊时显示
      visible: (item: SessionItem) => item.type === RoomTypeEnum.SINGLE
    },
    {
      label: () => t('menu.remove_from_list'),
      icon: 'delete',
      click: async (item: SessionItem) => {
        await handleMsgDelete(item.roomId)
      }
    },
    {
      // 私密房间是**房间级**标记（privateRoomRegistry），不再是 session.hide 展示态。
      // 标记前强制校验「已设密码 + 已解锁」，否则私密只是给谁都能点开的房间贴标签。
      label: (item: SessionItem) =>
        isRoomPrivate(item.roomId) ? t('home.secret_chat.unmark_private') : t('home.secret_chat.mark_private'),
      icon: 'lock',
      click: async (item: SessionItem) => {
        await togglePrivateRoom(item, { confirmEnableEncryption })
      },
      // 群聊成员不可控，标成私密会产生假承诺
      visible: (item: SessionItem) => item.type === RoomTypeEnum.SINGLE
    },
    {
      label: (item: SessionItem) => {
        if (item.type === RoomTypeEnum.SINGLE) return t('menu.delete_friend')
        if (item.operate === SessionOperateEnum.DISSOLUTION_GROUP) return t('menu.dissolve_group')
        return t('menu.leave_group')
      },
      icon: (item: SessionItem) => {
        if (item.type === RoomTypeEnum.SINGLE) return 'forbid'
        if (item.operate === SessionOperateEnum.DISSOLUTION_GROUP) return 'logout'
        return 'logout'
      },
      click: async (item: SessionItem) => {
        logger.debug('删除好友或退出群聊执行')
        // 单聊：删除好友
        if (item.type === RoomTypeEnum.SINGLE) {
          if (!item.detailId) return
          await contactStore.onDeleteFriend(item.detailId)
          await handleMsgDelete(item.roomId)
          showFeedback(t('message.message_menu.delete_friend_success'), 'success')
          return
        }

        // 群聊：检查是否是频道
        if (item.roomId === '1') {
          showFeedback(
            item.operate === SessionOperateEnum.DISSOLUTION_GROUP
              ? t('message.message_menu.cannot_dissolve_channel')
              : t('message.message_menu.cannot_quit_channel'),
            'warning'
          )
          return
        }

        // 群聊：解散或退出
        if (item.operate === SessionOperateEnum.DISSOLUTION_GROUP) {
          await matrixRoomActionFacade.dissolveRoom(item.roomId)
        } else {
          await matrixRoomActionFacade.leaveRoom(item.roomId)
        }
        await handleMsgDelete(item.roomId)
        showFeedback(
          item.operate === SessionOperateEnum.DISSOLUTION_GROUP
            ? t('message.message_menu.dissolve_group_success')
            : t('message.message_menu.quit_group_success'),
          'success'
        )
      },
      visible: (item: SessionItem) => {
        // 单聊：只在operate为DELETE_FRIEND时显示
        if (item.type === RoomTypeEnum.SINGLE) {
          return item.operate === SessionOperateEnum.DELETE_FRIEND
        }

        // 群聊：不显示频道选项
        if (item.roomId === '1') return false

        // 群聊：始终显示退出选项，如果是群主则显示解散选项
        return true
      }
    }
  ])

  const handleNotificationChange = async (item: SessionItem, newType: NotificationTypeEnum) => {
    try {
      await matrixRoomNotificationService.setRoomNotification(item.roomId, newType)

      // 更新本地会话状态
      chatStore.updateSession(item.roomId, {
        muteNotification: newType
      })

      // 如果从免打扰切换到允许提醒，需要重新计算全局未读数
      if (item.muteNotification === NotificationTypeEnum.NOT_DISTURB && newType === NotificationTypeEnum.RECEPTION) {
        chatStore.updateTotalUnreadCount()
      }

      // 显示操作成功提示
      let message = ''
      switch (newType) {
        case NotificationTypeEnum.RECEPTION:
          message = t('message.message_menu.notification_allowed')
          break
        case NotificationTypeEnum.NOT_DISTURB:
          message = t('message.message_menu.notification_silent')
          // 设置免打扰时也需要更新全局未读数，因为该会话的未读数将不再计入
          chatStore.updateTotalUnreadCount()
          break
      }
      showFeedback(message, 'success')
    } catch (e) {
      showFeedback(String(e), 'error')
    }
  }

  const _visibleMenu = (item: SessionItem) => {
    if (item.account === UserType.BOT) {
      return menuList.value.filter((_, index) => BOT_ALLOWED_MENU_INDEXES.has(index))
    }
    return menuList.value
  }

  const _visibleSpecialMenu = (item: SessionItem) => {
    if (item.account === UserType.BOT) {
      return []
    }
    return specialMenuList.value
  }

  return {
    msgBoxShow,
    handleMsgClick,
    handleMsgDelete,
    handleMsgDblclick,
    menuList,
    specialMenuList,
    visibleMenu: _visibleMenu,
    visibleSpecialMenu: _visibleSpecialMenu,
    preloadChatRoom
  }
}
