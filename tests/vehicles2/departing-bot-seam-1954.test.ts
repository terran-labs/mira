/**
 * #1954: departing bots stay inside the terrain collider window when the player moves across a
 * wrapping world, and held arrivals follow toroidal seam shifts (`Vehicle.shiftBy`) instead of
 * snapping back to unshifted coordinates.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { BotManager } from '../../src/bots/BotManager'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { botCount, botsKeepCount } from '../../src/bots/params'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { DEPART_SECONDS, Materialize } from '../../src/vehicles/effects/Materialize'
import { createTerrainColliders, recenterTerrainColliders } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { nearestImage, wrapCoord } from '../../shared/wrap'

beforeAll(initPhysics)

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
})

const N = 257
const CELL = 8
const SIZE = (N - 1) * CELL // 2048 m periodic tile, matching standard planets

function makeWrappingLand() {
  const world = createWorld(9.81)
  const heights = new Float32Array(N * N)
  const period = N - 1
  for (let iz = 0; iz < N; iz++) {
    const wz = iz === period ? 0 : iz
    const z = -SIZE / 2 + wz * CELL
    for (let ix = 0; ix < N; ix++) {
      const wx = ix === period ? 0 : ix
      const x = -SIZE / 2 + wx * CELL
      heights[iz * N + ix] = 15 + 3 * Math.sin((x / SIZE) * Math.PI * 2) * Math.cos((z / SIZE) * Math.PI * 2)
    }
  }
  const data = { resolution: N, cell: CELL, size: SIZE, heights } as unknown as TerrainData
  let colliderX = 0
  let colliderZ = 0
  let colliders = createTerrainColliders(world, data, colliderX, colliderZ)
  const heightAt = (x: number, z: number) => {
    const wx = wrapCoord(x, SIZE)
    const wz = wrapCoord(z, SIZE)
    const fx = Math.min(period - 1e-4, Math.max(0, (wx + SIZE / 2) / CELL))
    const fz = Math.min(period - 1e-4, Math.max(0, (wz + SIZE / 2) / CELL))
    const ix = Math.floor(fx), iz = Math.floor(fz)
    const tx = fx - ix, tz = fz - iz
    const h = (a: number, b: number) => heights[b * N + a]
    return (h(ix, iz) * (1 - tx) + h(ix + 1, iz) * tx) * (1 - tz) + (h(ix, iz + 1) * (1 - tx) + h(ix + 1, iz + 1) * tx) * tz
  }
  const normalAt = (x: number, z: number, out: Vector3) =>
    out.set(heightAt(x - 1, z) - heightAt(x + 1, z), 2, heightAt(x, z - 1) - heightAt(x, z + 1)).normalize()
  const pad = { x: -780, z: 48 }
  const terrain = {
    size: SIZE,
    wrapSize: SIZE,
    heightAt,
    normalAt,
    materializationPoint: () => ({ position: new Vector3(pad.x, heightAt(pad.x, pad.z) + 2, pad.z), heading: 0 }),
    spawnPoint: (i: number) => ({ position: new Vector3(pad.x + i * 10, heightAt(pad.x + i * 10, pad.z) + 2, pad.z), heading: 0 }),
    dispose() {},
  } as unknown as BotTerrain

  const systems = new Set<System>()
  const scene = new Scene()
  const game = {
    world,
    scene,
    camera: new PerspectiveCamera(),
    tick: 0,
    time: 0,
    frames: 1,
    input: { state: emptyInput(), external: emptyInput(), suspended: false },
    add<T extends System>(sys: T): T { systems.add(sys); return sys },
    remove(sys: System, dispose = true) {
      systems.delete(sys)
      if (dispose) sys.dispose?.()
    },
  } as unknown as Game

  const keepSeam = (player: MiraBuggy, others: () => readonly { body: { isValid(): boolean; translation(): { x: number; z: number } }; shiftBy(dx: number, dz: number): void }[]) => {
    const p = player.body.translation()
    const half = SIZE * 0.5
    for (const v of others()) {
      if (v === player || !v.body.isValid()) continue
      const t = v.body.translation()
      const dxo = t.x - p.x, dzo = t.z - p.z
      const ox = dxo >= -half && dxo < half ? 0 : nearestImage(t.x, p.x, SIZE) - t.x
      const oz = dzo >= -half && dzo < half ? 0 : nearestImage(t.z, p.z, SIZE) - t.z
      if (ox || oz) v.shiftBy(ox, oz)
    }
    if (Math.abs(p.x - colliderX) > 96 || Math.abs(p.z - colliderZ) > 96) {
      colliderX = Math.round(p.x / CELL) * CELL
      colliderZ = Math.round(p.z / CELL) * CELL
      colliders = recenterTerrainColliders(world, colliders, data, colliderX, colliderZ)
    }
  }

  world.step()
  return { world, game, systems, terrain, heightAt, pad, keepSeam }
}

describe('departing bot seam wrapping (#1954)', () => {
  it('wraps departing bots with the terrain collider when the player teleports across the planet', async () => {
    const { world, game, systems, terrain, heightAt, pad, keepSeam } = makeWrappingLand()
    params.set(botsKeepCount.def.id, true)
    params.set(botCount.def.id, 1)

    const player = game.add(new MiraBuggy(game, terrain, new Vector3(pad.x, heightAt(pad.x, pad.z) + 1, pad.z)))
    player.isLocal = true
    const materialize = game.add(new Materialize(game, terrain))
    const bots = game.add(new BotManager(game, terrain, player))
    bots.setArrivalEffect(materialize)

    const rescues: string[] = []
    const off = onRescue(cause => rescues.push(cause))
    const errSpy = vi.spyOn(console, 'error')
    try {
      const step = () => {
        keepSeam(player, () => bots.physicalVehicles)
        for (const s of [...systems]) s.fixedUpdate?.(FIXED_DT)
        world.step()
        for (const s of [...systems]) s.postPhysics?.(FIXED_DT)
        for (const s of [...systems]) s.update?.(FIXED_DT, 1)
      }

      // Spawn Bot 0 at the pad and let it settle briefly.
      bots.update(FIXED_DT)
      expect(bots.vehicles).toHaveLength(1)
      const departing = bots.vehicles[0]
      for (let i = 0; i < 20; i++) step()

      // Remove bots and eject Bot 0 so it enters `leaving` (dynamic for DEPART_SECONDS while playing its departure cloud).
      params.set(botCount.def.id, 0)
      bots.ejectBot(0)
      expect(bots.vehicles).toHaveLength(0)
      expect(bots.physicalVehicles).toContain(departing)

      // Teleport the player across the planet (> SIZE/2 + 128 m from the pad), evicting the pad's old collider chunks.
      const dest = { x: 644, z: 764 }
      player.teleport(new Vector3(dest.x, heightAt(dest.x, dest.z) + 1, dest.z))

      // Step through the full departure window plus margin so `removeDeparting` finishes cleanly.
      const steps = Math.ceil((DEPART_SECONDS + 0.5) / FIXED_DT)
      for (let i = 0; i < steps; i++) {
        step()
        if (bots.physicalVehicles.includes(departing) && departing.body.isValid()) {
          const p = player.body.translation()
          const b = departing.body.translation()
          expect(Math.abs(b.x - p.x)).toBeLessThanOrEqual(SIZE * 0.5 + 1)
          expect(Math.abs(b.z - p.z)).toBeLessThanOrEqual(SIZE * 0.5 + 1)
        }
      }

      // Flush the departure promise callback.
      await Promise.resolve()
      expect(bots.physicalVehicles).toHaveLength(0)
      expect(departing.groundGuardHits).toBe(0)
      expect(player.groundGuardHits).toBe(0)
      expect(rescues).toEqual([])
      expect(errSpy.mock.calls.filter(args => String(args[0]).includes('guardGround'))).toEqual([])
    } finally {
      errSpy.mockRestore()
      off()
      bots.dispose()
      materialize.dispose()
      player.dispose()
      world.free()
    }
  })

  it('carries a held Materialize pose across Vehicle.shiftBy so pin() never snaps it back off the collider', async () => {
    const { world, game, terrain, heightAt, pad } = makeWrappingLand()
    const v = new MiraBuggy(game, terrain, new Vector3(pad.x, heightAt(pad.x, pad.z) + 1, pad.z))
    v.isLocal = false
    const materialize = new Materialize(game, terrain)
    try {
      const done = materialize.begin(v, { holdSeconds: 0.4, hover: 0.5 })
      expect(materialize.isHeld(v)).toBe(true)

      // Shift the held vehicle one tile east while pinned.
      v.shiftBy(SIZE, 0)
      const shiftedX = pad.x + SIZE
      for (let i = 0; i < Math.ceil(0.6 / FIXED_DT); i++) {
        materialize.fixedUpdate(FIXED_DT)
        v.fixedUpdate(FIXED_DT)
        world.step()
        v.postPhysics(FIXED_DT)
        materialize.postPhysics()
      }
      await done
      expect(Math.abs(v.body.translation().x - shiftedX)).toBeLessThan(2)
      expect(v.groundGuardHits).toBe(0)
    } finally {
      materialize.dispose()
      v.dispose()
      world.free()
    }
  })

  it('wires bots.physicalVehicles into ProceduralTerrain.followSeam in src/main.ts', () => {
    const main = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8')
    expect(main).toMatch(/followSeam\?\.\([^\n]*others:\s*\(\)\s*=>\s*bots\.physicalVehicles/)
  })
})
