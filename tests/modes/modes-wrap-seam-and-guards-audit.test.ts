import * as THREE from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import type { Game } from '../../src/core/Game'
import { HillMarker } from '../../src/modes/HillMarker'
import { LocalRescue, StuckTimer, inStickyLiquid } from '../../src/modes/Koth'
import { BoundsGuard, TagMarker } from '../../src/modes/Tag'
import { computeHillZone } from '../../src/modes/hill'
import { inZone } from '../../shared/protocol'
import { nearestImage } from '../../shared/wrap'

describe('HillMarker wrap-seam placement and non-finite guards', () => {
  it('re-syncs wall group position after setZone(null) + setImage(0, 0) + re-entering same KotH zone across the ±1024 m seam', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const marker = new HillMarker(game, { heightAt: () => 12 })
    try {
      const zone = { x: -1010, z: 20, inner: 15, outer: 40, yMin: 5, yMax: 45 }
      marker.setZone(zone)
      // Player stands across the +1024 m seam at x = +1020: nearest image shifts hill by +2048 m.
      const shiftX = nearestImage(zone.x, 1020, 2048) - zone.x
      expect(shiftX).toBe(2048)
      marker.setImage(shiftX, 0)
      const group = (marker as unknown as { group: THREE.Group }).group
      const posts = (marker as unknown as { posts: THREE.InstancedMesh }).posts
      expect(group.position.x).toBe(zone.x + 2048)
      expect(posts.position.x).toBe(2048)

      // Mode leaves KotH -> Explore: zone clears and placeHill resets image to (0, 0) while zone is null.
      marker.setZone(null)
      marker.setImage(0, 0)
      expect(posts.position.x).toBe(0)

      // Mode re-enters KotH on the same zone: wall group MUST align with posts at (0, 0), not stay stranded at +2048 m.
      marker.setZone(zone)
      expect(group.position.x).toBe(zone.x)
      expect(posts.position.x).toBe(0)
    } finally {
      marker.dispose()
    }
  })

  it('guards non-finite dt, image offsets, zones, and terrain heights in HillMarker and stays idempotent on dispose', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const marker = new HillMarker(game, { heightAt: () => NaN })
    marker.setZone({ x: NaN, z: 0, inner: 0, outer: 20, yMin: 0, yMax: 20 })
    expect(marker.visible).toBe(false)

    marker.setZone({ x: 10, z: -10, inner: 0, outer: 20, yMin: 5, yMax: 30 })
    expect(marker.visible).toBe(true)
    marker.setImage(NaN, Infinity)
    marker.tint = 'mine'
    marker.update(NaN)
    marker.update(Infinity)
    marker.update(0.1)

    const postMat = (marker as unknown as { postMaterial: THREE.MeshBasicMaterial }).postMaterial
    expect(Number.isFinite(postMat.color.r)).toBe(true)
    expect(Number.isFinite(postMat.color.g)).toBe(true)
    expect(Number.isFinite(postMat.color.b)).toBe(true)

    marker.dispose()
    expect(() => marker.dispose()).not.toThrow()
  })
})

describe('KotH lava exclusion, game principle, and StuckTimer / computeHillZone guards', () => {
  it('never moves or teleports a player vehicle in lava (only marks stuck/freed) and guards non-finite inputs', () => {
    expect(inStickyLiquid({ liquidHeightAt: () => 5, liquidKindAt: () => 'lava' }, { x: NaN, y: 1, z: 0 })).toBe(false)
    expect(inStickyLiquid({ liquidHeightAt: () => 5, liquidKindAt: () => 'lava' }, { x: 0, y: NaN, z: 0 })).toBe(false)

    // StuckTimer handles t = 0 clear start, non-finite time, NaN delay, and clock rewind cleanly.
    const timer = new StuckTimer()
    expect(timer.step(NaN, true, 3)).toBe(null)
    expect(timer.step(0, true, NaN)).toBe('stuck')
    expect(timer.step(100, true, NaN)).toBe(null) // NaN delay never prematurely teleports/returns
    expect(timer.step(0, false, NaN)).toBe(null) // clearSince = 0 is preserved, not overwritten
    expect(timer.step(0.6, false, NaN)).toBe('crawled')
    expect(timer.stuck).toBe(false)

    // LocalRescue never moves the player vehicle even after sitting in lava for minutes.
    const teleport = vi.fn()
    const pos = { x: 0, y: 0, z: 0 }
    const game = { time: 1 } as unknown as Game
    const terrain = { liquidHeightAt: () => 5, liquidKindAt: () => 'lava' } as unknown as import('../../src/world/Terrain').Terrain
    const player = { body: { translation: () => pos }, teleport } as unknown as import('../../src/vehicles/Vehicle').Vehicle
    const rescue = new LocalRescue(game, terrain, player)
    const onStuck = vi.fn()
    const onFreed = vi.fn()
    rescue.onStuck = onStuck
    rescue.onFreed = onFreed
    for (let s = 1; s <= 120; s++) {
      game.time = s
      rescue.check()
    }
    expect(onStuck).toHaveBeenCalledTimes(1)
    expect(onFreed).not.toHaveBeenCalled()
    expect(teleport).not.toHaveBeenCalled()
    expect(rescue.stuck).toBe(true)

    // Player drives out under own power and stays clear >= 0.5 s.
    pos.y = 10
    game.time = 121
    rescue.check()
    game.time = 121.6
    rescue.check()
    expect(onFreed).toHaveBeenCalledTimes(1)
    expect(rescue.stuck).toBe(false)
    expect(teleport).not.toHaveBeenCalled()
  })

  it('keeps computeHillZone finite on invalid scale and scores across the ±1024 m seam via inZone wrapSize', () => {
    const zone = computeHillZone({
      heightAt: () => 10,
      spawnPoint: () => ({ position: { x: -1020, z: 0 } }),
      summit: () => null,
    }, NaN)
    expect(zone.outer).toBe(25)
    expect(inZone(zone, [1020, 12, 0], 2048)).toBe(true)
    expect(inZone(zone, [0, 12, 0], 2048)).toBe(false)
  })
})

describe('TagMarker & BoundsGuard non-finite guards', () => {
  it('guards non-finite dt and target position in TagMarker and zeroes non-finite angvel in BoundsGuard', () => {
    const scene = new THREE.Scene()
    const game = { scene, camera: new THREE.PerspectiveCamera() } as unknown as Game
    const marker = new TagMarker(game)
    const target = { object: new THREE.Group(), zorb: { active: false } } as unknown as import('../../src/vehicles/Vehicle').Vehicle
    target.object.position.set(NaN, 5, 0)
    marker.target = target
    marker.update(NaN)
    const obj = marker.mesh
    expect(obj.visible).toBe(false)

    target.object.position.set(10, 5, -20)
    marker.update(0.1)
    expect(obj.visible).toBe(true)
    expect(Number.isFinite(obj.position.y)).toBe(true)
    expect(Number.isFinite(obj.rotation.y)).toBe(true)
    marker.dispose()
    expect(() => marker.dispose()).not.toThrow()

    const setLinvel = vi.fn()
    const setAngvel = vi.fn()
    const player = {
      body: {
        translation: () => ({ x: 0, y: 10, z: 0 }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        angvel: () => ({ x: NaN, y: 0, z: 0 }),
        setLinvel,
        setAngvel,
      },
      teleport: vi.fn(),
    }
    const guard = new BoundsGuard(player as never, { wrapSize: 2048, size: 2048, spawnPoint: () => ({ position: new THREE.Vector3(), heading: 0 }) } as never)
    guard.postPhysics()
    expect(setAngvel).toHaveBeenCalledWith({ x: 0, y: 0, z: 0 }, true)
  })
})
