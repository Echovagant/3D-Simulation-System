<template>
  <div
    v-if="loading || error || empty"
    class="viewport-state"
    :class="{ 'viewport-state--error': Boolean(error) }"
    role="status"
  >
    <div class="viewport-state-inner">
      <div v-if="loading" class="viewport-state-spinner" aria-hidden="true"></div>
      <p class="viewport-state-title">{{ title }}</p>
      <p v-if="description" class="viewport-state-description">{{ description }}</p>
      <button v-if="error && retry" type="button" class="viewport-state-retry" @click="retry">
        重试
      </button>
      <slot />
    </div>
  </div>
</template>

<script lang="ts" setup>
/**
 * 3D 视口的统一状态层：加载 / 错误 / 空态 / WebGL 降级。
 *
 * 四个 3D 区域以前各写一套加载与空态，AI 初始化失败甚至只写控制台。
 * 这个组件只负责「状态怎么呈现」，不接管场景初始化；由各视口传状态进来。
 */
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    loading?: boolean
    error?: string
    empty?: boolean
    /** 空态标题；加载与错误时会按状态覆盖 */
    title?: string
    loadingText?: string
    retry?: () => void
  }>(),
  {
    loading: false,
    error: '',
    empty: false,
    title: '等待会话',
    loadingText: '正在初始化 3D 场景',
    retry: undefined,
  },
)

const title = computed(() => {
  if (props.error) return '3D 场景初始化失败'
  if (props.loading) return '加载 3D 环境…'
  return props.title
})

const description = computed(() => {
  if (props.error) return props.error
  if (props.loading) return props.loadingText
  return ''
})
</script>

<style scoped>
.viewport-state {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.72);
  color: var(--text-1);
  text-align: center;
  pointer-events: auto;
}

.viewport-state-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  max-width: 420px;
  padding: var(--space-6);
}

.viewport-state-spinner {
  width: 36px;
  height: 36px;
  border: 3px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: viewport-state-spin 0.9s linear infinite;
}

.viewport-state-title {
  margin: 0;
  font-size: var(--text-lg);
  font-weight: 600;
}

.viewport-state-description {
  margin: 0;
  color: var(--text-2);
  font-size: var(--text-sm);
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.viewport-state--error .viewport-state-title {
  color: var(--danger);
}

.viewport-state-retry {
  padding: var(--space-2) var(--space-5);
  border: 0;
  border-radius: var(--radius-md);
  background: var(--accent-strong);
  color: var(--accent-on);
  cursor: pointer;
}

@keyframes viewport-state-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .viewport-state-spinner {
    animation: none;
  }
}
</style>