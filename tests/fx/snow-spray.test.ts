import { describe, expect, it } from 'vitest'
import { Group, PerspectiveCamera, Scene, Vector2, Vector3 } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { snowLightLevels, type ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { setSnowStudy, tyrePowderGain } from '../../src/vehicles/effects/snowSpray'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { waterSortOf } from '../../src/world/water/acrossSurface'

interface Drive {
  speed?: number
  slip?: number
  fps?: number
  ice?: boolean
  hover?: boolean
  remote?: boolean
  jump?: boolean
  track?: boolean
  front?: boolean
  surface?: 'glass' | 'mud' | 'sand' | 'rock'
  night?: number
  look?: number
}

function drive({ speed = 18, slip = 0, fps = 30, ice = false, hover = false, remote = false, jump = false,
  track = false, front = false, surface, night = 0, look = LOOK_GLACIAL }: Drive = {}) {
  const systems: System[] = []
  const game = {
    scene: new Scene(), camera: new PerspectiveCamera(), frames: 0, renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game
  game.scene.userData.headlightLevel = night
  const terrain = {
    size: 4000, heightAt: () => 0, surfaceAt: () => surface ?? (track ? 'track' : ice ? 'ice' : 'snow'), lookIndex: () => look,
    normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
  } as unknown as Terrain
  const object = new Group(), point = new Vector3(), velocity = new Vector3(0, 0, -speed)
  const contacts = [{ grounded: true, point, normal: new Vector3(0, 1, 0), slip }]
  const vehicle = {
    kind: hover ? 'hovercraft' : remote ? 'buggy' : 'omega', object,
    body: { translation: () => object.position, linvel: () => velocity },
    input: { x: 0, y: 1, z: 1, brakes: false, special: false }, colors: { accent: '#40c0ff' },
    wheelsGrounded: hover ? 0 : 1, getWheelEffects: () => hover ? [] : contacts,
    liquidAir: () => hover ? 'cushion' : null,
  }
  object.position.y = 1
  const detach = attachVehicleEffects(game, terrain, vehicle as unknown as Vehicle, { local: !remote })
  const world = systems[0] as unknown as { dust: ParticleBatch; update(dt: number): void; precompileMeshes(): Iterable<unknown> }
  const spray: { z: number; up: number; back: number; width: number; powder: boolean; spray: boolean; blue: number; birth: number }[] = []
  try {
    const batch = world.dust
    const emit = batch.emit.bind(batch)
    batch.emit = (...args) => {
      spray.push({ z: args[0].z, up: args[1].y, back: args[1].z, width: args[3], powder: !!args[7], spray: args[7] === 'spray', blue: args[5].b, birth: batch.clock.value + (args[6] ?? 0) })
      emit(...args)
    }
    for (let i = 0; i <= fps; i++) {
      if (jump && i === Math.floor(fps / 2)) object.position.z -= 50
      if (i) object.position.z -= speed / fps
      point.set(1, 0, object.position.z + (front ? -1 : 1))
      world.update(1 / fps)
    }
    const warmed = [...world.precompileMeshes()]
    for (const half of [batch.mesh, batch.beyond]) {
      expect(waterSortOf(half)).toBe('split')
      expect(warmed).toContain(half)
    }
    return spray
  } finally {
    detach()
  }
}

describe('Glacial snow spray', () => {
  it('leaves daylight and night alone and keeps silver powder visible through dusk', () => {
    expect(tyrePowderGain(12, 1)).toBe(1)
    expect(tyrePowderGain(23, 1)).toBe(1)
    expect(tyrePowderGain(19.55, 0)).toBe(1)
    const dusk = tyrePowderGain(19.55, 1)
    expect(dusk).toBeGreaterThan(0)
    expect(dusk).toBeLessThan(tyrePowderGain(19.55, .5))
  })

  it('keeps daylight unchanged and separates twilight sky fill from headlight bounce', () => {
    const light = (night: number, lamps: number, exposure = 1) =>
      snowLightLevels(new Vector2(), night, exposure, lamps)
    expect(light(0, 1).length()).toBe(0)
    const unlit = light(1, 0), dusk = light(.5, .5), full = light(1, 1)
    expect(unlit.x).toBeGreaterThan(0)
    expect(unlit.y).toBe(0)
    expect(dusk.x).toBeGreaterThan(0)
    expect(dusk.x).toBeLessThan(full.x)
    expect(full.x).toBe(unlit.x)
    expect(dusk.y).toBeGreaterThan(0)
    expect(light(.5, 1).y).toBeGreaterThan(dusk.y)
    expect(light(1, 1, 4).multiplyScalar(4)).toEqual(full)
    expect(Number.isFinite(light(1, 1, 0).length())).toBe(true)
  })

  it('sweeps packed Glacial tracks in both lighting conditions without changing dirt tracks', () => {
    const day = drive({ track: true })
    const dusk = drive({ track: true, night: 1 })
    expect(day.length).toBeGreaterThan(0)
    expect(day.every(s => s.powder)).toBe(true)
    expect(dusk.length).toBeGreaterThan(0)
    expect(dusk.every(s => s.powder)).toBe(true)
    expect(dusk[0].blue).toBeGreaterThan(day[0].blue)
    expect(drive({ track: true, night: 1, look: 0 }).some(s => s.powder)).toBe(false)
  })

  it('covers the path behind the rear tyre between slow frames, without a frame rate bias', () => {
    const slow = drive({ fps: 15 }).filter(s => !s.spray)
    expect(slow.length).toBeGreaterThan(1)
    expect(Math.abs(slow.length - drive({ fps: 90 }).filter(s => !s.spray).length)).toBeLessThanOrEqual(1)
    for (const [i, sample] of slow.entries()) {
      expect(sample.up).toBeGreaterThan(0)
      expect(sample.back).toBeGreaterThan(0)
      if (i) expect(slow[i - 1].z - sample.z).toBeLessThan((sample.width + slow[i - 1].width) / 2)
    }
  })
  it('separates crystal arcs from a continuous ground wake at speed even on packed tracks', () => {
    for (const track of [false, true]) {
      const samples = drive({ speed: 31.4, fps: 30, track })
      const sheets = samples.filter(s => !s.spray)
      expect(samples.some(s => s.spray)).toBe(true)
      expect(sheets.length).toBeGreaterThan(1)
      for (let i = 1; i < sheets.length; i++) {
        const a = sheets[i - 1], b = sheets[i]
        expect(b.birth).toBeGreaterThan(a.birth)
        expect(a.z - b.z).toBeLessThan((a.width + b.width) / 2)
      }
    }
  })

  it('keeps long frames bounded and spray off hover skirts and other ground', () => {
    try {
      for (const look of ['A', 'B', 'C'] as const) {
        setSnowStudy(look)
        for (const front of [true, false]) {
          const samples = drive({ speed: 80, fps: 10, front })
          expect(samples.length).toBeGreaterThan(0)
          expect(samples.length).toBeLessThanOrEqual(10 * 12)
        }
      }
    } finally { setSnowStudy('A') }
    expect(drive({ hover: true }).some(p => p.spray)).toBe(false)
    for (const surface of ['glass', 'sand', 'mud', 'rock'] as const) {
      expect(drive({ surface, speed: 31.4 }).some(p => p.powder)).toBe(false)
    }
  })

  it('raises more powder with travel and slip, and none at rest', () => {
    expect(drive({ speed: 0 })).toHaveLength(0)
    const rolling = drive().length
    expect(rolling).toBeGreaterThan(drive({ speed: 8 }).length)
    expect(drive({ slip: 5 }).length).toBeGreaterThan(rolling)
  })
  it('uses both warmed water halves for remote wheels on ice and cushion wash', () => {
    expect(drive({ ice: true, remote: true }).length).toBeGreaterThan(0)
    expect(drive({ hover: true }).length).toBeGreaterThan(0)
  })
  it('does not draw a trail through a teleport', () => {
    const samples = drive({ jump: true })
    expect(samples.some(p => p.z < -50)).toBe(true)
    expect(samples.some(p => p.z < -10 && p.z > -50)).toBe(false)
  })
})
