<template>
  <MobileLayout :safe-area-top="true" :safe-area-bottom="false">
    <div class="h-full flex flex-col">
      <!-- 全局连接状态横幅：断线/重连/同步中，统一在本布局覆盖所有 Tab 子屏 -->
      <MobileConnectionBanner />
      <!-- G4 / D-08：前台非当前会话新消息的应用内提示条 -->
      <InAppMessageNoticeBar />

      <div class="flex-1 min-h-0" :class="showSidebar ? 'flex flex-row' : 'flex flex-col'">
        <!-- 横屏或展开态：TabBar 作为左侧垂直导航栏 -->
        <div v-if="showSidebar" class="flex-shrink-0 h-full">
          <TabBar ref="tabBarElement" vertical />
        </div>

        <div class="flex-1 overflow-hidden min-w-0">
          <RouterView v-slot="{ Component }">
            <keep-alive :max="10">
              <component :is="Component" :key="route.name" />
            </keep-alive>
          </RouterView>
        </div>

        <!-- 竖屏：TabBar 在底部 -->
        <div v-if="!showSidebar" class="flex-shrink-0">
          <TabBar ref="tabBarElement" />
        </div>
      </div>
    </div>
  </MobileLayout>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { useRoute } from 'vue-router'
import InAppMessageNoticeBar from '#/components/common/InAppMessageNoticeBar.vue'
import { useMobileBreakpoint } from '#/composables/useMobileBreakpoint'
import TabBar from '#/layout/tabBar/index.vue'
import { startMessageKeepAlive, stopMessageKeepAlive } from '#/platform/messageKeepAlive'
import { useLandscape } from '@/composables/useLandscape'

const route = useRoute()

// 进入移动端主界面（已登录态）：申请通知权限并启动 Android 保活前台服务；
// 离开主界面（退出登录）时停止前台服务，避免登出后仍常驻通知。
onMounted(() => {
  void startMessageKeepAlive()
})
onUnmounted(() => {
  void stopMessageKeepAlive()
})

// 横屏或展开态（>1024）时切换为带侧边导航的双栏布局
const { isLandscape } = useLandscape()
const { isExpanded } = useMobileBreakpoint()
const showSidebar = computed(() => isLandscape.value || isExpanded.value)
</script>

<style lang="scss"></style>
