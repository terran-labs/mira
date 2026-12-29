import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { warmStats } from '../../src/gear/warm'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { resetWaterSplitSurface, setWaterSplitSurface } from '../../src/world/water/sideOfSurface'

type MarksHandle = {
  setCrabHabitat(active: boolean): void
  mesh: THREE.InstancedMesh
  beyond: THREE.InstancedMesh
}

function makeHarness() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const systems: System[] = []
  const game = {
    scene,
    camera,
    isPaused: false,
    add(system: System) { systems.push(system); return system },
    remove(system: System) {
      const i = systems.indexOf(system)
      if (i >= 0) systems.splice(i, 1)
      system.dispose?.()
    },
  } as unknown as Game
  const terrain = {
    data: undefined,
    size: 2048,
    heightAt: () => 1,
  }
  const crabs = new SpaceCrabs(game, terrain, { fillVehicles() {} })
  const marks = (crabs as unknown as { marks: MarksHandle }).marks
  return { scene, camera, systems, game, crabs, marks }
}

describe('Beach crab burrow mark covered warm-up (#1203)', () => {
  it('exposes both water halves behind cover on entry and quality changes, then restores the sleeping pool', async () => {
    const { systems, crabs, marks } = makeHarness()
    setWaterSplitSurface(true, 0, true)
    try {
      marks.setCrabHabitat(true)
      const warm = systems.find(s => typeof s.warmCovered === 'function' && typeof s.drawCoveredGear === 'function')
      expect(warm).toBeDefined()
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)
      expect(marks.beyond.parent).toBe(marks.mesh)
      expect(marks.beyond.name).toBe('fx-beyond-water')
      expect(marks.beyond.userData.waterFarHalf).toBe(true)
      expect((marks.mesh.material as THREE.Material).name).toBe('crab burrow')
      expect(marks.beyond.material).toBe(marks.mesh.material)

      const assertBothExposed = () => {
        expect(marks.mesh.visible).toBe(true)
        expect(marks.mesh.count).toBeGreaterThan(0)
        expect(marks.beyond.visible).toBe(true)
        expect(marks.beyond.count).toBeGreaterThan(0)
      }

      // 1. Covered entry warm-up submits both halves and restores idle state.
      let entryDraws = 0
      await warm!.warmCovered!({
        yieldFrame: async () => {},
        draw: () => { entryDraws++; assertBothExposed() },
      })
      expect(entryDraws).toBeGreaterThan(0)
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)

      // 2. Covered graphics/quality change re-warms both halves via warmClimbLooks and drawCoveredGear.
      let climbDraws = 0
      await warm!.warmClimbLooks!({
        yieldFrame: async () => {},
        draw: () => { climbDraws++; assertBothExposed() },
      })
      expect(climbDraws).toBeGreaterThan(0)
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)

      let reliefDraws = 0
      warm!.drawCoveredGear!(() => { reliefDraws++; assertBothExposed() })
      expect(reliefDraws).toBe(1)
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)

      // 3. An interrupted covered draw still restores the dormant counts and visibility.
      expect(() => warm!.drawCoveredGear!(() => {
        assertBothExposed()
        throw new Error('interrupted')
      })).toThrow('interrupted')
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)
    } finally {
      crabs.dispose()
      resetWaterSplitSurface()
    }
  })

  it('keeps the beyond-water half dormant on a dry world and warms it after switching to a water world', async () => {
    const { systems, crabs, marks } = makeHarness()
    const prepared = new Set<string>()
    try {
      const warm = systems.find(s => typeof s.warmCovered === 'function')!
      setWaterSplitSurface(false, 0, false)
      let dryDraws = 0
      await warm.warmCovered!({
        yieldFrame: async () => {},
        prepared: key => prepared.has(key),
        draw: (_kind, _root, look) => {
          dryDraws++
          if (look) prepared.add(look)
          expect(marks.mesh.visible).toBe(false)
          expect(marks.mesh.count).toBe(0)
          expect(marks.beyond.visible).toBe(false)
          expect(marks.beyond.count).toBe(0)
        },
      })
      expect(dryDraws, 'no crab lives here: a look with nothing in it would be reported as not drawn').toBe(0)

      // Entering a water world changes the water-split key so both halves warm behind the veil.
      setWaterSplitSurface(true, 0, true)
      marks.setCrabHabitat(true)
      let wetDraws = 0
      await warm.warmCovered!({
        yieldFrame: async () => {},
        prepared: key => prepared.has(key),
        draw: (_kind, _root, look) => {
          wetDraws++
          if (look) prepared.add(look)
          expect(marks.mesh.visible).toBe(true)
          expect(marks.mesh.count).toBeGreaterThan(0)
          expect(marks.beyond.visible).toBe(true)
          expect(marks.beyond.count).toBeGreaterThan(0)
        },
      })
      expect(wetDraws).toBe(1)
      expect(marks.mesh.visible).toBe(false)
      expect(marks.mesh.count).toBe(0)
      expect(marks.beyond.count).toBe(0)
    } finally {
      crabs.dispose()
      resetWaterSplitSurface()
    }
  })

  it('releases the warmGear registration cleanly and idempotently on dispose', () => {
    const { game, systems, crabs } = makeHarness()
    try {
      expect(warmStats(game)).not.toBeNull()
      expect(systems.length).toBe(1)
      crabs.dispose()
      expect(warmStats(game)).toBeNull()
      expect(systems.length).toBe(0)
      // Second dispose must be a safe no-op.
      expect(() => crabs.dispose()).not.toThrow()
    } finally {
      crabs.dispose()
    }
  })
})
