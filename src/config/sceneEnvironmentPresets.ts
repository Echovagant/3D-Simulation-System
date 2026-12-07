/**
 * 四个 3D 区域共用的环境预设。
 *
 * 参考场景编辑器「环境与灯光」面板的「时段 × 天气」思路，把可控环境收敛成
 * 一组可直接切换的预设：晴天 / 清晨薄雾 / 黄昏 / 下雨 / 下雪。
 *
 * 预设只描述「环境长什么样」：背景、雾、灯光、地面与环境反射强度；
 * 不碰物体、相机与交互。每个预设都可独立开关/回退到 neutral。
 */

export interface SceneEnvironmentPreset {
  id: 'neutral' | 'sunny' | 'dawn' | 'dusk' | 'rain' | 'snow'
  name: string
  /** 背景渐变的三段颜色 */
  background: { top: string; middle: string; bottom: string }
  /** 雾：开关、颜色、按场地边长的起止倍率 */
  fog: { enabled: boolean; color: string; nearFactor: number; farFactor: number }
  /** 灯光：主光/补光/轮廓/环境/半球的色温与强度 */
  lights: {
    keyColor: string
    keyIntensity: number
    fillColor: string
    fillIntensity: number
    rimColor: string
    rimIntensity: number
    ambientIntensity: number
    hemiIntensity: number
  }
  /** 地面颜色与粗糙度 */
  ground: { color: string; roughness: number }
  /** PMREM 环境反射强度 */
  environmentIntensity: number
}

export const SCENE_ENVIRONMENT_PRESETS: Record<string, SceneEnvironmentPreset> = {
  neutral: {
    id: 'neutral',
    name: '中性（默认）',
    background: { top: '#1d2836', middle: '#121a23', bottom: '#0a0e13' },
    fog: { enabled: true, color: '#121a23', nearFactor: 0.9, farFactor: 2.6 },
    lights: {
      keyColor: '#fff1dc',
      keyIntensity: 2.0,
      fillColor: '#8fb4ff',
      fillIntensity: 0.65,
      rimColor: '#9fc6ff',
      rimIntensity: 0.7,
      ambientIntensity: 0.16,
      hemiIntensity: 0.55,
    },
    ground: { color: '#2b333d', roughness: 0.94 },
    environmentIntensity: 0.65,
  },
  sunny: {
    id: 'sunny',
    name: '晴天',
    background: { top: '#6f8fb5', middle: '#33465c', bottom: '#131a22' },
    fog: { enabled: true, color: '#8ea4b8', nearFactor: 1.1, farFactor: 3.0 },
    lights: {
      keyColor: '#fff4e0',
      keyIntensity: 2.2,
      fillColor: '#a9c8ff',
      fillIntensity: 0.75,
      rimColor: '#b8d8ff',
      rimIntensity: 0.8,
      ambientIntensity: 0.22,
      hemiIntensity: 0.7,
    },
    ground: { color: '#3a4a42', roughness: 0.9 },
    environmentIntensity: 0.8,
  },
  dawn: {
    id: 'dawn',
    name: '清晨薄雾',
    background: { top: '#7d8fa0', middle: '#3c4a56', bottom: '#151b22' },
    fog: { enabled: true, color: '#9aaab5', nearFactor: 0.55, farFactor: 2.0 },
    lights: {
      keyColor: '#ffe7c4',
      keyIntensity: 1.8,
      fillColor: '#a8c4e0',
      fillIntensity: 0.7,
      rimColor: '#c0d4e8',
      rimIntensity: 0.75,
      ambientIntensity: 0.2,
      hemiIntensity: 0.65,
    },
    ground: { color: '#36434c', roughness: 0.92 },
    environmentIntensity: 0.75,
  },
  dusk: {
    id: 'dusk',
    name: '黄昏',
    background: { top: '#8a6f78', middle: '#3f3340', bottom: '#161218' },
    fog: { enabled: true, color: '#6b5560', nearFactor: 0.8, farFactor: 2.4 },
    lights: {
      keyColor: '#ffd2a0',
      keyIntensity: 1.9,
      fillColor: '#9fa8d8',
      fillIntensity: 0.6,
      rimColor: '#d8a8b8',
      rimIntensity: 0.8,
      ambientIntensity: 0.18,
      hemiIntensity: 0.6,
    },
    ground: { color: '#3f3438', roughness: 0.92 },
    environmentIntensity: 0.7,
  },
  rain: {
    id: 'rain',
    name: '下雨',
    background: { top: '#4a5560', middle: '#232c34', bottom: '#0e1216' },
    fog: { enabled: true, color: '#4a5560', nearFactor: 0.45, farFactor: 1.8 },
    lights: {
      keyColor: '#c8d4e0',
      keyIntensity: 1.4,
      fillColor: '#8fa4b8',
      fillIntensity: 0.6,
      rimColor: '#9fb4c8',
      rimIntensity: 0.65,
      ambientIntensity: 0.2,
      hemiIntensity: 0.6,
    },
    ground: { color: '#252e34', roughness: 0.85 },
    environmentIntensity: 0.55,
  },
  snow: {
    id: 'snow',
    name: '下雪',
    background: { top: '#b8c4cc', middle: '#5c6a74', bottom: '#1e262c' },
    fog: { enabled: true, color: '#c8d4dc', nearFactor: 0.7, farFactor: 2.2 },
    lights: {
      keyColor: '#f0f4f8',
      keyIntensity: 1.8,
      fillColor: '#c0d0e0',
      fillIntensity: 0.75,
      rimColor: '#d8e4f0',
      rimIntensity: 0.8,
      ambientIntensity: 0.24,
      hemiIntensity: 0.75,
    },
    ground: { color: '#8a949c', roughness: 0.95 },
    environmentIntensity: 0.85,
  },
}

export const DEFAULT_SCENE_ENVIRONMENT_PRESET = 'neutral'