<template>
  <van-config-provider
    :theme="settingStore.themeContent === ThemeEnum.DARK ? 'dark' : 'light'"
    :theme-vars="mobileThemeVars"
    class="h-full">
    <div
      class="h-full flex flex-col box-border"
      :class="{
        'bg-cover bg-center bg-no-repeat': props.backgroundImage,
        'tjg-aurora': !props.backgroundImage
      }"
      :style="mergedStyle">
      <!-- 顶部安全区域 -->
      <div :class="[{ 'safe-area-top': safeAreaTop }, props.topSafeAreaClass]" />

      <!-- 内容区域 -->
      <div class="flex-1 min-h-0">
        <slot></slot>
      </div>

      <!-- 底部安全区域：键盘弹出时键盘已覆盖 Home Indicator，不再叠加 -->
      <div
        v-if="safeAreaBottom && keyboardInset === 0"
        :class="[{ 'safe-area-bottom': safeAreaBottom }, props.bottomSafeAreaClass]" />
    </div>
  </van-config-provider>
</template>

<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { useViewportInset } from '#/composables/useViewportInset'
import { resolveAlbumMimeType } from '#/services/localAlbumScanner'
import { useMessageSound } from '@/composables/common/useMessageSound'
import { useMitt } from '@/composables/common/useMitt'
import { MittEnum, MsgEnum, NotificationTypeEnum, TauriCommand, ThemeEnum, WsResponseMessageType } from '@/enums'
import type { MessageType } from '@/stores/domains/chat/chat'
import { useChatStore } from '@/stores/domains/chat/chat'
import { useSettingStore } from '@/stores/domains/settings/setting'
import { useUserStore } from '@/stores/domains/user/user'
import { useFileStore } from '@/stores/domains/widget/file'
import { useGlobalStore } from '@/stores/domains/widget/global'
import { invokeSilently } from '@/utils/TauriInvokeHandler'

interface MobileLayoutProps {
  /** 是否应用顶部安全区域 */
  safeAreaTop?: boolean
  /** 是否应用底部安全区域 */
  safeAreaBottom?: boolean
  /** 背景图片URL */
  backgroundImage?: string
  /** 顶部安全区域的自定义 CSS class */
  topSafeAreaClass?: string
  /** 底部安全区域的自定义 CSS class */
  bottomSafeAreaClass?: string
}

const route = useRoute()
const router = useRouter()
const chatStore = useChatStore()
const fileStore = useFileStore()
const userStore = useUserStore()
const globalStore = useGlobalStore()
const settingStore = useSettingStore()

/**
 * 移动端 Vant 主题变量
 * - 字号：将全局字号缩放接入 Vant 字号变量，使移动端组件真正响应字号设置
 * - 玻璃：导航栏 / 标签栏 / 弹层 / 输入框统一走 design-tokens，避免 Vant 默认实色盖住氛围层
 */
const mobileThemeVars = {
  fontSizeXs: 'var(--tjg-font-size-xs)',
  fontSizeSm: 'var(--tjg-font-size-sm)',
  fontSizeMd: 'var(--tjg-font-size-base)',
  fontSizeLg: 'var(--tjg-font-size-lg)',
  navBarBackground: 'transparent',
  tabbarBackground: 'transparent',
  tabbarItemTextColor: 'var(--tjg-text-secondary)',
  tabbarItemActiveColor: 'var(--tjg-color-primary-600)',
  popupBackground: 'var(--tjg-glass-sheet-bg)',
  fieldInputTextColor: 'var(--tjg-text-primary)'
}

const userUid = computed(() => userStore.userInfo?.uid ?? '')
const { playMessageSound } = useMessageSound()
const { keyboardInset } = useViewportInset()

const props = withDefaults(defineProps<MobileLayoutProps>(), {
  safeAreaTop: true,
  safeAreaBottom: true,
  backgroundImage: '',
  topSafeAreaClass: '',
  bottomSafeAreaClass: ''
})

// 计算背景图样式
const backgroundImageStyle = computed(() => {
  const styles: Record<string, string> = {}

  // 设置背景图片
  if (props.backgroundImage) {
    // 处理路径别名 @/ 转换为 /src/
    let imagePath = props.backgroundImage
    if (imagePath.startsWith('@/')) {
      imagePath = imagePath.replace('@/', '/src/')
    }
    styles.backgroundImage = `url(${imagePath})`
  }
  return styles
})

/** 仅带底部输入栏的页面按键盘高度抬升，其余页面不因键盘弹出被整体压缩（X-5） */
const bottomInputInset = computed(() => (route.meta.bottomInput ? keyboardInset.value : 0))

const mergedStyle = computed(() => ({
  // 无自定义背景图时交给 .tjg-aurora 的氛围层铺底，玻璃面才有可折射的底色
  backgroundColor: props.backgroundImage ? 'var(--tjg-surface-panel)' : undefined,
  paddingBottom: bottomInputInset.value ? `${bottomInputInset.value}px` : undefined,
  ...backgroundImageStyle.value
}))

/**
 * 从消息中提取文件信息并添加到 file store
 */
const addFileToStore = (data: MessageType) => {
  const { message } = data
  const { type, body, roomId, id } = message

  // 只处理图片和视频类型
  if (type !== MsgEnum.IMAGE && type !== MsgEnum.VIDEO) {
    return
  }

  // 提取文件信息
  const fileUrl = body.url
  if (!fileUrl) {
    return
  }

  // 从 URL 中提取文件名
  let fileName = ''
  try {
    const urlObj = new URL(fileUrl)
    const pathname = urlObj.pathname
    fileName = pathname.substring(pathname.lastIndexOf('/') + 1)
  } catch (e) {
    // 如果不是有效的 URL，直接使用消息 ID 作为文件名
    fileName = `${id}.${type === MsgEnum.IMAGE ? 'jpg' : 'mp4'}`
  }

  // 从文件名中提取后缀
  const suffix = fileName.includes('.')
    ? fileName.substring(fileName.lastIndexOf('.') + 1)
    : type === MsgEnum.IMAGE
      ? 'jpg'
      : 'mp4'

  // 确定 MIME 类型：统一走标准映射，避免自造 video/mov 这类不存在的类型
  const mimeType = type === MsgEnum.IMAGE || type === MsgEnum.VIDEO ? resolveAlbumMimeType(suffix) : ''

  // 添加到 file store
  fileStore.addFile({
    id,
    roomId,
    fileName,
    type: type === MsgEnum.IMAGE ? 'image' : 'video',
    url: fileUrl,
    suffix,
    mimeType
  })
}

/** 处理收到的消息 */
useMitt.on(WsResponseMessageType.RECEIVE_MESSAGE, async (data: MessageType) => {
  if (chatStore.checkMsgExist(data.message.roomId, data.message.id)) {
    return
  }
  // 只有在聊天室页面且当前选中的会话就是消息来源的会话时，才不增加未读数
  chatStore.pushMsg(data, {
    isActiveChatView:
      route.path.startsWith('/mobile/chatRoom') && globalStore.currentSessionRoomId === data.message.roomId,
    activeRoomId: globalStore.currentSessionRoomId || ''
  })
  data.message.sendTime = new Date(data.message.sendTime).getTime()
  await invokeSilently(TauriCommand.SAVE_MSG, {
    data
  })

  // 如果是图片或视频消息，添加到 file store
  addFileToStore(data)
  if (data.fromUser.uid !== userUid.value) {
    // 获取该消息的会话信息
    const session = chatStore.sessionList.find((s) => s.roomId === data.message.roomId)

    // 只有非免打扰的会话才播放消息音效
    if (session && session.muteNotification !== NotificationTypeEnum.NOT_DISTURB) {
      await playMessageSound()
    }
  }

  await globalStore.updateGlobalUnreadCount()
})

// 当前会话被解散/退出/被踢出后，移动端聊天子路由统一退回消息列表
useMitt.on(MittEnum.DELETE_SESSION, () => {
  if (route.path.startsWith('/mobile/chatRoom')) {
    void router.replace('/mobile/message')
  }
})
</script>

<style scoped lang="scss">
.safe-area-top {
  flex-shrink: 0;
  padding-top: var(--safe-area-inset-top, 0px);
  padding-top: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px));
}
.safe-area-bottom {
  flex-shrink: 0;
  padding-bottom: var(--safe-area-inset-bottom, 0px);
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px));
}
</style>
