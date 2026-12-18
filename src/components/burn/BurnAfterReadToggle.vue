<template>
  <div class="burn-toggle-wrapper">
    <button
      data-test="burn-toggle"
      type="button"
      class="burn-toggle-btn"
      :class="{ 'burn-toggle-btn--active': enabled }"
      :title="t('chat.burn.toggle_title')"
      :aria-label="t('chat.burn.toggle_title')"
      :aria-pressed="enabled"
      @click="toggle">
      <svg class="burn-toggle-icon" aria-hidden="true">
        <use href="#timer"></use>
      </svg>
    </button>

    <div v-if="enabled" data-test="burn-durations" class="burn-durations">
      <button
        v-for="opt in DURATIONS"
        :key="opt.value"
        :data-test="`burn-duration-${opt.value}`"
        class="burn-duration-btn"
        :class="{ 'burn-duration-btn--selected': opt.value === selectedDuration }"
        @click="selectDuration(opt.value)">
        {{ opt.label }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    enabled: boolean
    duration?: number | undefined
  }>(),
  { duration: 60 }
)

const emit = defineEmits<{
  'update:enabled': [value: boolean]
  'select-duration': [seconds: number]
}>()

const DURATIONS = [
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
  { value: 300, label: '5m' },
  { value: 3600, label: '1h' },
  { value: 86400, label: '24h' }
] as const

const selectedDuration = computed(() => props.duration)

function toggle() {
  emit('update:enabled', !props.enabled)
}

function selectDuration(seconds: number) {
  emit('select-duration', seconds)
}
</script>

<style scoped>
.burn-toggle-wrapper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.burn-toggle-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  color: var(--tjg-text-tertiary);
  transition:
    color var(--tjg-motion-duration-normal),
    background-color var(--tjg-motion-duration-normal),
    border-color var(--tjg-motion-duration-normal),
    box-shadow var(--tjg-motion-duration-normal),
    opacity var(--tjg-motion-duration-normal),
    transform var(--tjg-motion-duration-normal);
}

.burn-toggle-btn:hover {
  background: var(--tjg-surface-list-hover);
  color: var(--tjg-text-primary);
}

.burn-toggle-btn--active {
  background: color-mix(in srgb, var(--tjg-color-danger-500) 15%, transparent);
  color: var(--tjg-color-danger-500);
}

.burn-toggle-icon {
  width: 16px;
  height: 16px;
}

.burn-durations {
  display: flex;
  gap: 2px;
  padding: 2px;
  background: var(--tjg-surface-elevated);
  border: 1px solid var(--tjg-border-default);
  border-radius: 6px;
}

.burn-duration-btn {
  padding: 2px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: var(--tjg-text-xs);
  color: var(--tjg-text-secondary);
  cursor: pointer;
  transition:
    color var(--tjg-motion-duration-fast),
    background-color var(--tjg-motion-duration-fast),
    border-color var(--tjg-motion-duration-fast),
    box-shadow var(--tjg-motion-duration-fast),
    opacity var(--tjg-motion-duration-fast),
    transform var(--tjg-motion-duration-fast);
}

.burn-duration-btn:hover {
  background: var(--tjg-surface-list-hover);
}

.burn-duration-btn--selected {
  background: var(--tjg-color-primary-600);
  color: white;
}
</style>
