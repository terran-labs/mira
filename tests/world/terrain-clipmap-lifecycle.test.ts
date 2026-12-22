import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { limbDrop } from '../../src/world/curve'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('terrain, clipmap, and groundcover lifecycle hygiene', () => {
  it('clears swish tracks and transient benders when switching to a new world or disposing, while keeping them on same-world rebuild', () => {
    const worldA = generateTerrain(42, { ...defaultTerrainSettings(), look: 1 }, { size: 512, resolution: 129 })
    const worldB = generateTerrain(99, { ...defaultTerrainSettings(), look: 8 }, { size: 512, resolution: 129 })
    const sampler = new HeightSampler(worldA)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500)
    const start = worldA.layout.spawns[0]
    camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 4, start.z)

    const cover = new GroundCover(scene, sampler, camera)
    try {
      cover.setLevel(2)
      const buggy = new THREE.Object3D()
      buggy.userData.vehicleTouch = () => ({ kind: 'buggy', zorbRadius: 0, grounded: 4 })
      const hover = new THREE.Object3D()
      hover.userData.vehicleTouch = () => ({ kind: 'hovercraft', zorbRadius: 0, grounded: 0 })
      cover.setVehicles(() => [buggy, hover])

      for (let i = 0; i < 20; i++) {
        const x = start.x - 4 + i * 0.2
        buggy.position.set(x, sampler.heightAt(x, start.z - 6) + 0.7, start.z - 6)
        hover.position.set(x, sampler.heightAt(x, start.z + 6) + 1.2, start.z + 6)
        cover.update(1 / 60)
      }
      cover.pulse(start.x + 4, start.z, 10, 1)
      cover.update(1 / 60)

      expect(cover.tracked(start.x - 2, start.z - 6).bend).toBeGreaterThan(0.8)
      expect(cover.pressed().length).toBeGreaterThan(0)

      // Same-world rebuild (e.g. quality tier change) preserves active grass tracks.
      cover.rebuild()
      expect(cover.tracked(start.x - 2, start.z - 6).bend).toBeGreaterThan(0.8)

      // World switch replaces TerrainData and must clear old swish tracks, pulses, and wash benders.
      sampler.data = worldB
      cover.rebuild()
      expect(cover.tracked(start.x - 2, start.z - 6).bend).toBe(0)
      expect(cover.pressed()).toEqual([])

      // Re-stamp in world B, then verify dispose() clears active swish tracks and benders too.
      for (let i = 0; i < 10; i++) {
        const x = start.x - 2 + i * 0.2
        buggy.position.set(x, sampler.heightAt(x, start.z - 6) + 0.7, start.z - 6)
        hover.position.set(x, sampler.heightAt(x, start.z + 6) + 1.2, start.z + 6)
        cover.update(1 / 60)
      }
      expect(cover.tracked(start.x - 1, start.z - 6).bend).toBeGreaterThan(0.8)
      cover.dispose()
      expect(cover.tracked(start.x - 1, start.z - 6).bend).toBe(0)
      expect(cover.pressed()).toEqual([])
    } finally {
      cover.dispose()
    }
  })

  it('preserves Alpine zoned snow across surfaces cache hit and subsequent setCoverShade', () => {
    const look = createTerrainMaterial()
    const geo = new THREE.PlaneGeometry(4, 4, 2, 2)
    const mesh = new THREE.Mesh(geo, look.material)
    const shade = (_at: unknown, col: unknown) => col
    try {
      // 1. Visit granitic Alpine with snow (builds curZoneSnow and caches snapshot).
      look.setLook(2, false, false, 60, false, true, 4)
      look.setZoneTop(180)
      look.setCoverShade(shade as never)
      const before = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(before.vertex, before.fragment, 'wgsl')).toEqual([])

      // 2. Visit Volcanic (cache miss sets closure curZoneSnow = null).
      look.setLook(0, true, true, 1e6, false, false, 0)

      // 3. Return to Alpine (cache hit must restore curZoneSnow), then re-attach cover shade.
      look.setLook(2, false, false, 60, false, true, 4)
      look.setCoverShade(shade as never)
      const after = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(after.vertex, after.fragment, 'wgsl')).toEqual([])
      expect(after.fragment).toBe(before.fragment)
    } finally {
      geo.dispose()
      look.dispose()
    }
  })

  it('clears ClipmapField microListeners and resets clipmap limbEase on dispose', () => {
    const data = generateTerrain(7, { ...defaultTerrainSettings(), look: 2 }, { size: 512, resolution: 129 })
    const field = new ClipmapField()
    const material = new THREE.MeshBasicMaterial()
    const clip = createClipmap(data, material, field)
    let microFired = 0
    field.onMicroEnable(() => { microFired++ })
    try {
      // High-altitude camera update activates planetary limb ease.
      clip.updateLod(new THREE.Vector3(0, 600, 0))
      const bend = new THREE.Vector3(0, 0, 1 / 1200)
      const dropBefore = limbDrop(bend, 200, 100, 0)
      expect(dropBefore).toBeGreaterThanOrEqual(0)

      clip.dispose()

      // Disposing clipmap must zero limbEase and clear field micro listeners.
      expect(limbDrop(bend, 200, 100, 0)).toBe(0)
      field.setMicroGain(1)
      expect(microFired).toBe(0)
    } finally {
      material.dispose()
    }
  })
})
