<template>
  <section class="env-panel">
    <button
      type="button"
      class="env-head"
      :aria-expanded="!collapsed"
      @click="collapsed = !collapsed"
    >
      <span class="env-title">环境与灯光</span>
      <span class="env-chevron" aria-hidden="true">{{ collapsed ? '▸' : '▾' }}</span>
    </button>

    <div v-show="!collapsed" class="env-body">
      <div class="env-presets" role="group" aria-label="环境预设">
        <button
          v-for="preset in presets"
          :key="preset.id"
          type="button"
          class="env-preset"
          :class="{ active: environment.preset === preset.id }"
          :title="preset.description"
          @click="applyPreset(preset.id)"
        >
          {{ preset.name }}
        </button>
      </div>

      <div v-for="slider in SLIDERS" :key="slider.key" class="env-row">
        <span class="env-label">{{ slider.label }}</span>
        <input
          type="range"
          class="env-slider"
          :data-key="slider.key"
          :aria-label="`${slider.label}强度`"
          :min="slider.min"
          :max="slider.max"
          :step="slider.step"
          :value="environment[slider.key]"
          @input="updateIntensity(slider.key, $event)"
        />
        <span class="env-value">{{ environment[slider.key].toFixed(2) }}</span>
      </div>

      <label class="env-row env-row-color">
        <span class="env-label">主光颜色</span>
        <input
          type="color"
          class="env-color"
          data-key="sunColor"
          :value="environment.sunColor"
          @input="updateColor('sunColor', $event)"
        />
      </label>

      <label class="env-row env-row-color">
        <span class="env-label">背景色</span>
        <input
          type="color"
          class="env-color"
          data-key="background"
          :value="environment.background"
          @input="updateColor('background', $event)"
        />
      </label>

      <label class="env-row env-row-fog">
        <span class="env-label">雾</span>
        <input
          type="checkbox"
          class="env-fog-toggle"
          :checked="environment.fogEnabled"
          @change="updateFogEnabled"
        />
        <input
          type="color"
          class="env-color"
          data-key="fogColor"
          aria-label="雾颜色"
          :disabled="!environment.fogEnabled"
          :value="environment.fogColor"
          @input="updateColor('fogColor', $event)"
        />
      </label>

      <div class="env-row env-row-fog-distance">
        <label class="env-fog-field">
          <span class="env-label">near</span>
          <input
            type="number"
            class="env-number"
            data-key="fogNear"
            min="0"
            max="500"
            step="1"
            :disabled="!environment.fogEnabled"
            :value="Math.round(environment.fogNear)"
            @change="updateFogDistance('fogNear', $event)"
          />
        </label>
        <label class="env-fog-field">
          <span class="env-label">far</span>
          <input
            type="number"
            class="env-number"
            data-key="fogFar"
            min="0"
            max="1000"
            step="1"
            :disabled="!environment.fogEnabled"
            :value="Math.round(environment.fogFar)"
            @change="updateFogDistance('fogFar', $event)"
          />
        </label>
      </div>

      <button type="button" class="env-reset" @click="reset">重置环境</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useSceneEditorStore } from '@/stores/sceneEditorStore'
import { SCENE_ENVIRONMENT_PRESETS } from '@/utils/sceneEnvironment'
import type { SceneEnvironment, SceneEnvironmentPreset } from '@/types'

const store = useSceneEditorStore()

/** 右侧栏空间有限：默认折叠，点标题展开 */
const collapsed = ref(true)

const environment = computed(() => store.environment)
const presets = SCENE_ENVIRONMENT_PRESETS

const SLIDERS = [
  { key: 'ambientIntensity', label: '环境光', min: 0, max: 1.5, step: 0.01 },
  { key: 'sunIntensity', label: '主光', min: 0, max: 4, step: 0.05 },
  { key: 'fillIntensity', label: '补光', min: 0, max: 3, step: 0.05 },
  { key: 'rimIntensity', label: '轮廓光', min: 0, max: 3, step: 0.05 },
] as const

type SliderKey = (typeof SLIDERS)[number]['key']
type ColorKey = 'sunColor' | 'background' | 'fogColor'
type FogDistanceKey = 'fogNear' | 'fogFar'

const inputValue = (event: Event): string => (event.target as HTMLInputElement).value

const applyPreset = (preset: SceneEnvironmentPreset) => {
  store.applyEnvironmentPreset(preset)
}

const updateIntensity = (key: SliderKey, event: Event) => {
  const value = Number(inputValue(event))
  if (!Number.isFinite(value)) return
  store.setEnvironment({ [key]: value } as SceneEnvironment)
}

const updateColor = (key: ColorKey, event: Event) => {
  store.setEnvironment({ [key]: inputValue(event) } as SceneEnvironment)
}

const updateFogEnabled = (event: Event) => {
  store.setEnvironment({ fogEnabled: (event.target as HTMLInputElement).checked })
}

const updateFogDistance = (key: FogDistanceKey, event: Event) => {
  const value = Number(inputValue(event))
  if (!Number.isFinite(value)) return
  store.setEnvironment({ [key]: value } as SceneEnvironment)
}

const reset = () => {
  store.resetEnvironment()
}
</script>

<style scoped>
.env-panel {
  border-bottom: 1px solid var(--border-subtle);
  padding: 8px 12px 10px;
}

.env-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 4px 0;
  background: none;
  border: none;
  color: var(--text-1);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.env-chevron {
  color: var(--text-3);
  font-size: 12px;
}

.env-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
}

.env-presets {
  display: flex;
  gap: 6px;
}

.env-preset {
  flex: 1 1 0;
  padding: 5px 8px;
  background-color: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 12px;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.env-preset.active {
  background-color: var(--accent-soft);
  border-color: rgba(var(--accent-rgb), 0.4);
  color: var(--accent);
}

.env-preset:hover:not(.active) {
  background-color: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-1);
}

.env-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
}

.env-label {
  flex: 0 0 52px;
  color: var(--text-2);
}

.env-slider {
  flex: 1 1 auto;
  min-width: 0;
  accent-color: var(--accent-strong);
}

.env-value {
  flex: 0 0 34px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.env-color {
  width: 40px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: none;
  cursor: pointer;
}

.env-color:disabled,
.env-number:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.env-fog-toggle {
  accent-color: var(--accent-strong);
}

.env-row-fog-distance {
  gap: 12px;
}

.env-fog-field {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 0;
}

.env-fog-field .env-label {
  flex: 0 0 auto;
  color: var(--text-3);
}

.env-number {
  width: 100%;
  min-width: 0;
  padding: 3px 6px;
  background-color: var(--bg-inset);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  color: var(--text-1);
  font-size: 12px;
}

.env-reset {
  align-self: flex-start;
  padding: 5px 10px;
  background-color: transparent;
  color: var(--text-2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  cursor: pointer;
  font-size: 12px;
}

.env-reset:hover {
  background-color: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-1);
}
</style>
