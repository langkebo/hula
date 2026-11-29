<template>
  <div class="admin-layout">
    <AdminSidebar :mobile-open="mobileMenuOpen" @close="mobileMenuOpen = false" @back-home="goHome" />

    <div class="admin-main">
      <ActionBar :shrink="false" class="shrink-0" />
      <div class="admin-header">
        <div class="admin-header-left">
          <button
            class="admin-menu-toggle"
            :aria-label="t('admin.menuToggle')"
            :aria-expanded="mobileMenuOpen"
            @click="mobileMenuOpen = !mobileMenuOpen">
            <AdminNavIcon name="menuToggle" size="20px" />
          </button>
          <h2 class="admin-page-title">{{ currentPageTitle }}</h2>
        </div>
        <div class="admin-header-actions">
          <n-tag :type="statusTagType" size="small">{{ statusLabel }}</n-tag>
        </div>
      </div>

      <div class="admin-content">
        <router-view v-if="navState === 'ready'" />
        <div v-else class="admin-state-panel">
          <h3 class="admin-state-title">{{ stateTitle }}</h3>
          <p class="admin-state-description">{{ stateDescription }}</p>
          <button
            v-if="navState === 'unavailable'"
            class="admin-state-retry"
            type="button"
            :disabled="retrying"
            @click="retryProbe">
            {{ retrying ? t('admin.availability.retrying') : t('admin.availability.retry') }}
          </button>
        </div>
      </div>
    </div>

    <div v-clickable v-if="mobileMenuOpen" class="admin-overlay" @click="mobileMenuOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import AdminSidebar from './AdminSidebar.vue'
import AdminNavIcon from './icons/AdminNavIcon.vue'
import { useAdminNav } from './useAdminNav'

const router = useRouter()
const { t } = useI18n()
const { navState, retrying, stateTitle, stateDescription, statusTagType, statusLabel, currentPageTitle, retryProbe } =
  useAdminNav()

const mobileMenuOpen = ref(false)

// 后台子路由均未声明 meta.title，路由守卫不会更新窗口标题，
// 标题会停留在上一个声明了 meta.title 的页面。进入后台后由当前导航项统一驱动。
// 离开后台时恢复进入前的标题，避免标题停留在「XX 管理 - Tjg」。
const previousTitle = document.title
watchEffect(() => {
  document.title = `${currentPageTitle.value} - Tjg`
})
onBeforeUnmount(() => {
  document.title = previousTitle
})

const goHome = () => {
  router.push('/message')
}
</script>

<style scoped lang="scss">
@use '@/styles/scss/global/responsive.scss' as responsive;

.admin-layout {
  display: flex;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--admin-bg);
}

.admin-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  min-width: 0;
}

.admin-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 24px;
  background: var(--admin-card-bg);
  border-bottom: 1px solid var(--admin-header-border);
  flex-shrink: 0;
}

.admin-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.admin-menu-toggle {
  display: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 8px;
  border: 1px solid var(--admin-header-border);
  background: var(--admin-card-bg);
  cursor: pointer;
  color: var(--admin-title-color);
  transition:
    color var(--tjg-motion-duration-normal),
    background-color var(--tjg-motion-duration-normal),
    border-color var(--tjg-motion-duration-normal),
    box-shadow var(--tjg-motion-duration-normal),
    opacity var(--tjg-motion-duration-normal),
    transform var(--tjg-motion-duration-normal);

  &:hover {
    background: var(--tjg-surface-list-hover);
  }
}

.admin-page-title {
  font-size: 18px;
  font-weight: 600;
  color: var(--admin-title-color);
  margin: 0;
}

.admin-content {
  flex: 1;
  overflow-y: auto;
  padding: 24px;
}

.admin-state-panel {
  max-width: 480px;
  padding: 24px;
  border: 1px solid var(--admin-header-border);
  border-radius: 12px;
  background: var(--admin-card-bg);
}

.admin-state-title {
  margin: 0 0 8px;
  font-size: 16px;
  font-weight: 600;
  color: var(--admin-title-color);
}

.admin-state-description {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--tjg-text-secondary);
}

.admin-state-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 16px;
  padding: 8px 16px;
  border: none;
  border-radius: 8px;
  background: var(--tjg-color-primary-600);
  color: var(--tjg-text-inverse);
  font-size: 13px;
  cursor: pointer;
  transition: opacity var(--tjg-motion-duration-normal);

  &:hover:not(:disabled) {
    opacity: 0.9;
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
}

.admin-overlay {
  display: none;
  position: fixed;
  inset: 0;
  background: color-mix(in srgb, var(--tjg-surface-media-preview) 40%, transparent);
  z-index: 99;
}

@include responsive.down('md') {
  .admin-menu-toggle {
    display: flex;
  }

  .admin-overlay {
    display: block;
  }

  .admin-header {
    padding: 12px 16px;
  }

  .admin-page-title {
    font-size: 16px;
  }

  .admin-content {
    padding: 16px;
  }
}
</style>
