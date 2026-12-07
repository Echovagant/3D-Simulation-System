<template>
  <div class="env-preset-selector">
    <label class="env-preset-label">环境</label>
    <select :value="modelValue" aria-label="环境预设" @change="onPresetChange">
      <option v-for="preset in presets" :key="preset.id" :value="preset.id">
        {{ preset.name }}
      </option>
    </select>
    <label class="env-grid-toggle">
      <input type="checkbox" :checked="gridVisible" @change="onGridToggle" />
      网格
    </label>
  </div>
</template>

<script setup lang="ts">
import { SCENE_ENVIRONMENT_PRESETS } from '@/config/sceneEnvironmentPresets'

const props = defineProps<{ modelValue: string; gridVisible: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:gridVisible': [value: boolean]
}>()

const presets = Object.values(SCENE_ENVIRONMENT_PRESETS)

const onPresetChange = (event: Event): void => {
  emit('update:modelValue', (event.target as HTMLSelectElement).value)
}
const onGridToggle = (event: Event): void => {
  emit('update:gridVisible', (event.target as HTMLInputElement).checked)
}
</script>

<style scoped>
.env-preset-selector {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--text-2);
}

.env-preset-label {
  color: var(--text-3);
}

.env-preset-selector select {
  padding: 4px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-panel-raised);
  color: var(--text-1);
  font-size: var(--text-xs);
}

.env-grid-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--text-2);
}
</style>