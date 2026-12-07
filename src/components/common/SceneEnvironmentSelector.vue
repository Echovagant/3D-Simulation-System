<template>
  <div class="env-selector">
    <span class="env-selector-label">时段</span>
    <select
      :value="timeOfDay"
      aria-label="时段"
      title="切换清晨 / 正午 / 黄昏 / 夜晚"
      @change="onTimeChange"
    >
      <option v-for="item in timePresets" :key="item.id" :value="item.id">
        {{ item.name }}
      </option>
    </select>
    <span class="env-selector-label">天气</span>
    <select
      :value="weather"
      aria-label="天气"
      title="切换晴 / 多云 / 阴 / 雨 / 雾 / 雪"
      @change="onWeatherChange"
    >
      <option v-for="item in weatherPresets" :key="item.id" :value="item.id">
        {{ item.name }}
      </option>
    </select>
    <label class="env-grid-toggle">
      <input type="checkbox" :checked="gridVisible" @change="onGridToggle" />
      网格
    </label>
  </div>
</template>

<script setup lang="ts">
import { SCENE_TIME_PRESETS, SCENE_WEATHER_PRESETS } from '@/utils/sceneEnvironment'
import type { SceneTimeOfDay, SceneWeather } from '@/types'

defineProps<{
  timeOfDay: SceneTimeOfDay
  weather: SceneWeather
  gridVisible: boolean
}>()

const emit = defineEmits<{
  'update:timeOfDay': [value: SceneTimeOfDay]
  'update:weather': [value: SceneWeather]
  'update:gridVisible': [value: boolean]
}>()

const timePresets = SCENE_TIME_PRESETS
const weatherPresets = SCENE_WEATHER_PRESETS

const onTimeChange = (event: Event): void => {
  emit('update:timeOfDay', (event.target as HTMLSelectElement).value as SceneTimeOfDay)
}
const onWeatherChange = (event: Event): void => {
  emit('update:weather', (event.target as HTMLSelectElement).value as SceneWeather)
}
const onGridToggle = (event: Event): void => {
  emit('update:gridVisible', (event.target as HTMLInputElement).checked)
}
</script>

<style scoped>
.env-selector {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--text-2);
}

.env-selector-label {
  color: var(--text-3);
}

.env-selector select {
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