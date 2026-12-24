/**
 * The basalt columns' switch in the ground (issue 884, material.ts).
 *
 * What must stay true for a player: off is the ground without columns, on every world; on reaches Fire's drawn shader and
 * nothing else's, and only where the broken beds it stands in are drawn; and the ground still compiles with it,
 * on a phone's tier and a desktop's. three.js files a compiled program under the material's key string, so a switch
 * missing from that string draws the same picture on and off (that happened to the beds, #898).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainBasaltColumns, terrainBedBreakup } from '../../shared/previewParams'
import { createTerrainMaterial, terrainCliffGeologyDetail } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const FIRE = 0, DESERT = 1, MOON = 7
const detail = terrainCliffGeologyDetail.value
const turn = (basalt: number, beds = 1): void => { params.set(terrainBedBreakup.def.id, beds); params.set(terrainBasaltColumns.def.id, basalt) }
afterEach(() => { turn(terrainBasaltColumns.def.default, terrainBedBreakup.def.default); params.set(terrainCliffGeologyDetail.def.id, detail) })

describe('the basalt columns switch (#884)', () => {
  it('changes the drawn ground of Fire, and gives the same ground back when off', () => {
    turn(0)
    const ground = createTerrainMaterial()
    try {
      ground.setLook(FIRE, true, false, 1e6, false, false, 0, 1)
      const m = ground.material, key = m.customProgramCacheKey(), colour = m.colorNode, normal = m.normalNode
      turn(1)
      expect(m.customProgramCacheKey()).not.toBe(key)
      expect(m.colorNode).not.toBe(colour)
      expect(m.normalNode).not.toBe(normal)
      turn(0)
      expect(m.customProgramCacheKey()).toBe(key)
      expect(m.colorNode).toBe(colour)
    } finally { ground.dispose() }
  })

  for (const [name, look, beds] of [['Desert', DESERT, 1], ['the Moon', MOON, 1], ['Fire with whole beds', FIRE, 0]] as const) {
    it(`leaves ${name} alone`, () => {
      turn(0, beds)
      const ground = createTerrainMaterial()
      try {
        ground.setLook(look, look === FIRE, false, 1e6, false, false, 0, 1)
        const m = ground.material, key = m.customProgramCacheKey(), colour = m.colorNode
        turn(1, beds)
        expect(m.customProgramCacheKey()).toBe(key)
        expect(m.colorNode).toBe(colour)
      } finally { ground.dispose() }
    })
  }

  it('leaves a Fire world made before the basalt as it was, and follows the world on the next visit', () => {
    turn(0)
    const ground = createTerrainMaterial()
    try {
      ground.setLook(FIRE, true, false, 1e6)
      const m = ground.material, old = m.customProgramCacheKey(), colour = m.colorNode
      turn(1)
      expect(m.customProgramCacheKey()).toBe(old)
      expect(m.colorNode).toBe(colour)
      ground.setLook(FIRE, true, false, 1e6, false, false, 0, 1)
      expect(m.customProgramCacheKey()).not.toBe(old)
      ground.setLook(FIRE, true, false, 1e6)
      expect(m.customProgramCacheKey()).toBe(old)
      expect(m.colorNode).toBe(colour)
    } finally { ground.dispose() }
  })

  it('is gone after leaving Fire and back on returning to it', () => {
    turn(1)
    const ground = createTerrainMaterial()
    try {
      ground.setLook(FIRE, true, false, 1e6, false, false, 0, 1)
      const fire = ground.material.customProgramCacheKey()
      ground.setLook(DESERT, false, false, 1e6, false, false, 0, 1)
      expect(ground.material.customProgramCacheKey()).not.toBe(fire)
      ground.setLook(FIRE, true, false, 1e6, false, false, 0, 1)
      expect(ground.material.customProgramCacheKey()).toBe(fire)
    } finally { ground.dispose() }
  })

  for (const tier of [1, 2]) {
    it(`compiles to a different, valid shader at geology tier ${tier}`, () => {
      turn(0)
      params.set(terrainCliffGeologyDetail.def.id, tier)
      const ground = createTerrainMaterial(), geo = new T.PlaneGeometry(4, 4, 2, 2)
      try {
        ground.setLook(FIRE, true, false, 1e6, false, false, 0, 1)
        ground.setRoads([], 2048, [{ x: 0, z: 0 }])
        const n = geo.getAttribute('position').count
        geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
        geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
        const mesh = new T.Mesh(geo, ground.material)
        const off = buildStages(mesh, T.WGSLNodeBuilder)
        turn(1)
        const on = buildStages(mesh, T.WGSLNodeBuilder)
        expect(on.fragment).not.toBe(off.fragment)
        expect(shaderScopeErrors(on.vertex, on.fragment, 'wgsl')).toEqual([])
        const flow = /fn (\w+)\s*\(\s*p\s*:\s*vec3<f32>,\s*n\s*:\s*vec3<f32>,\s*state/.exec(on.fragment)?.[1]
        const calls = flow ? on.fragment.split(`${flow}(`).length - 1 + on.fragment.split(`${flow} (`).length - 1 - 1 : -1
        console.log(`basalt tier ${tier}: ground fragment ${off.fragment.length} to ${on.fragment.length}, +${on.fragment.length - off.fragment.length}, columns called ${calls} time(s)`)
      } finally { geo.dispose(); ground.dispose() }
    })
  }
})
