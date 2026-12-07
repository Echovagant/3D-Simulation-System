// @vitest-environment jsdom
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { createGridOverlay, createGroundMaterial } from './groundMaterial'

describe('地面材质', () => {
  it('无 2D canvas 上下文时回退纯色材质，网格返回 null，不抛异常', () => {
    const { material, textures } = createGroundMaterial(40)
    expect(material.color.getHex()).toBe(0x3a444e)
    expect(material.roughness).toBe(0.92)
    expect(material.side).toBe(THREE.DoubleSide)
    expect(textures).toEqual([])
    expect(createGridOverlay(40)).toBeNull()
  })
})