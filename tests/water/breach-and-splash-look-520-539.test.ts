/**
 * Issues #539 (leading + trailing water breach splashes) and #520 (organic water splash visuals
 * with 3 selectable preview looks on `water.splashLook` 1..3).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { Ripples } from '../../src/world/water/ripples'
import { Spray, WATER_SPLASH_LOOK_NAMES, waterSplashLook } from '../../src/world/water/spray'
import { SpraySim, sprayCapacity, type WakeShape } from '../../src/world/water/spraySim'
import { easeWake, submergedFraction, wakePresence } from '../../src/world/water/waterEffectsMath'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const flat = { liquidHeightAt: () => 0 }
const DT = 1 / 60

function climbThroughSurface(
  sim: SpraySim,
  opts: { ball?: number; height: number; beam: number; mass: number; startY: number; endY: number; vy: number },
) {
  const { ball = 0, height, beam, mass, startY, endY, vy } = opts
  let y = startY
  let presence = 0
  let leadFrame = -1
  let trailFrame = -1
  let leadDrops = 0
  let trailDrops = 0
  let frame = 0
  while (y < endY) {
    const top = y + height * 0.5
    const bottom = y - height * 0.5
    presence = easeWake(presence, wakePresence(top, height, 0), DT)
    const fraction = (ball ? submergedFraction(bottom, bottom + 1, 0) : submergedFraction(bottom, top, 0)) * presence
    const leadsBefore = sim.leadingBreaches
    const trailsBefore = sim.trailingBreaches
    const dropsBefore = sim.dropletCount
    sim.step(DT)
    const shape: WakeShape = { ball, under: -top, height, beam, mass }
    sim.vehicle('v', frame * 3 * DT, 0, 0, 3, vy, 0, fraction, DT, 1, shape)
    if (sim.leadingBreaches > leadsBefore) {
      leadFrame = frame
      leadDrops = sim.dropletCount - dropsBefore
    }
    if (sim.trailingBreaches > trailsBefore) {
      trailFrame = frame
      trailDrops = sim.dropletCount - dropsBefore
    }
    y += vy * DT
    frame++
  }
  return { leadFrame, trailFrame, leadDrops, trailDrops }
}

afterEach(() => {
  params.set(waterSplashLook.def.id, waterSplashLook.def.default)
})

describe('leading and trailing water breach splashes (#539)', () => {
  it.each([
    ['large Zorb (r=5.25)', { ball: 5.25, height: 10.5, beam: 5.25, mass: 120, startY: -16, endY: 10, vy: 11 }],
    ['compact Zorb (r=2.5)', { ball: 2.5, height: 5.0, beam: 2.5, mass: 50, startY: -12, endY: 7, vy: 10 }],
    ['heavy tall vehicle (Leviathan-scale)', { ball: 0, height: 3.1, beam: 1.45, mass: 185, startY: -8, endY: 5, vy: 9 }],
    ['wide craft (Hover-scale)', { ball: 0, height: 1.6, beam: 1.8, mass: 70, startY: -6, endY: 4, vy: 8 }],
    ['compact wheeled craft (Buggy-scale)', { ball: 0, height: 1.2, beam: 1.1, mass: 30, startY: -5, endY: 4, vy: 8 }],
  ] as const)('%s emits majestic splashes on BOTH leading and trailing edges while counting one exit cycle', (_label, cfg) => {
    const sim = new SpraySim(sprayCapacity(2), flat)
    const res = climbThroughSurface(sim, cfg)
    expect(sim.leadingBreaches).toBe(1)
    expect(sim.trailingBreaches).toBe(1)
    expect(sim.exits).toBe(1)
    expect(res.leadFrame).toBeGreaterThanOrEqual(0)
    expect(res.trailFrame).toBeGreaterThan(res.leadFrame)
    expect(res.leadDrops).toBeGreaterThan(20)
    expect(res.trailDrops).toBeGreaterThan(20)

    const cap = sim.cap.droplets
    const a = new Float32Array(cap * 4), b = new Float32Array(cap * 4), c = new Float32Array(cap * 4)
    const count = sim.packDroplets(a, b, c)
    expect(count).toBeGreaterThan(50)
    for (let i = 0; i < count * 4; i++) {
      expect(Number.isFinite(a[i]) && Number.isFinite(b[i]) && Number.isFinite(c[i])).toBe(true)
    }
  })

  it('scales breach splash size generically with mass/beam/height without kind gating', () => {
    const small = new SpraySim(sprayCapacity(2), flat)
    const smallRes = climbThroughSurface(small, { ball: 0, height: 1.2, beam: 1.0, mass: 30, startY: -7, endY: 5, vy: 8 })
    const large = new SpraySim(sprayCapacity(2), flat)
    const largeRes = climbThroughSurface(large, { ball: 0, height: 3.2, beam: 1.6, mass: 200, startY: -7, endY: 5, vy: 8 })
    expect(largeRes.leadDrops).toBeGreaterThan(smallRes.leadDrops)
    expect(largeRes.trailDrops).toBeGreaterThan(smallRes.trailDrops)
  })
})

describe('organic water splash visuals & preview looks (#520)', () => {
  it('exposes client-scoped water.splashLook with betaDefault 1 and 3 named organic styles', () => {
    expect(waterSplashLook.def).toMatchObject({
      id: 'water.splashLook',
      scope: 'client',
      default: 0,
      betaDefault: 1,
      min: 0,
      max: 3,
      step: 1,
    })
    expect(Object.keys(WATER_SPLASH_LOOK_NAMES)).toEqual(['0', '1', '2', '3'])
  })

  it('compiles water and lava Spray shaders cleanly in WGSL and GLSL across all splashLook modes', () => {
    for (const liquid of ['water', 'lava'] as const) {
      const scene = new T.Scene()
      const ripples = new Ripples()
      const spray = new Spray(scene, ripples, flat, liquid)
      spray.prepareClimb()
      const meshes = spray.meshes
      expect(meshes.length).toBe(2)
      try {
        for (const look of [0, 1, 2, 3]) {
          params.set(waterSplashLook.def.id, look)
          for (const mesh of meshes) {
            const wgsl = buildStages(mesh, T.WGSLNodeBuilder)
            expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${liquid} ${mesh.name} look=${look} WGSL`).toEqual([])
            const glsl = buildStages(mesh, T.GLSLNodeBuilder)
            expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${liquid} ${mesh.name} look=${look} GLSL`).toEqual([])
          }
        }
      } finally {
        spray.dispose()
        ripples.dispose()
      }
    }
  })
})
