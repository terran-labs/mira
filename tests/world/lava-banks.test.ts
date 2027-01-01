import { afterEach, describe, expect, it } from 'vitest'
import { DataUtils, GLSLNodeBuilder, type Mesh, type MeshStandardNodeMaterial, Object3D, PerspectiveCamera, Scene, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { float, vec2 } from 'three/tsl'
import { params } from '../../shared/params'
import { lavaBankEmbers, lavaBankMargin, lavaBankRocks, lavaBankStyle } from '../../shared/previewParams'
import { presetCell } from '../../src/core/quality'
import { LateJob, drain, nextFrame } from '../../src/core/sliced'
import {
  BANK_FAR_CELL, BANK_FAR_REACH, BANK_LOOKS, BANK_NEAR_CELL, BANK_NEAR_RANGE, BANK_NEAR_REACH, BANK_ROLL_HYSTERESIS, type BankHit, type BankSources, LavaBankField,
  bankAllowsPlant, bankAt, bankLookNow, bankMarginNow, bankSample, bankStyleNow,
} from '../../src/world/terrain/lavaBanks'
import { landMap } from '../../src/world/weather/terrainShade'
import { lavaContactLocal } from '../../src/world/terrain/lavaContact'
import { type BankGround, LavaBankRocks, bankContact, bankShardGeometry, bankStoneGeometry, plantBankStones, rockShareNow } from '../../src/world/terrain/LavaBankRocks'
import { KEPT_SWEEP_FRAMES, RETIRE_FRAMES, type RetireRenderer, clearRetired, freeRetired } from '../../src/core/retire'
import { EMBER_MAX, LavaBankEmbers, emberAt, emberShareNow, emberSites } from '../../src/world/terrain/LavaBankEmbers'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { createLavaMaterial } from '../../src/fx/material'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { GroundTiles, changedGround } from '../../src/world/terrain/groundTiles'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { lodWarmers } from '../../src/world/lod/lodWarm'

// A river 8 m wide running east along z = 0 at height 10, and a pool of radius 6 at (0, 60).
const sources: BankSources = {
  strips: [{ points: [{ x: -100, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, { x: 100, y: 12, z: 0 }], half: 4 }],
  discs: [{ x: 0, z: 60, radius: 6, surface: 20 }],
  worldSize: 0,
}
const hit = (): BankHit => ({ distance: 0, dirX: 0, dirZ: 0, surface: 0 })

afterEach(() => {
  for (const p of [lavaBankStyle, lavaBankMargin, lavaBankRocks, lavaBankEmbers]) params.set(p.def.id, p.def.default)
})

describe('fractured glass on Fire banks', () => {
  it('stays inside the stone culling bounds with lit faces at both distances', () => {
    for (const fine of [true, false]) {
      const cut = bankShardGeometry(fine), basalt = bankStoneGeometry(fine ? 3 : 1)
      try {
        expect(cut.index!.count).toBeLessThanOrEqual(basalt.index!.count)
        const p = cut.getAttribute('position'), n = cut.getAttribute('normal')
        for (let i = 0; i < p.count; i++) {
          expect(Math.hypot(p.getX(i), p.getY(i), p.getZ(i))).toBeLessThanOrEqual(1.35)
          expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1)
        }
      } finally {
        cut.dispose()
        basalt.dispose()
      }
    }
  })
})

describe('where the lava is', () => {
  it('measures to the river edge, with the way to it and its surface there', () => {
    const h = hit()
    expect(bankAt(sources, 50, 9, 20, h)).toBe(true)
    expect(h.distance).toBeCloseTo(5, 6)
    expect(h.dirX).toBeCloseTo(0, 6)
    expect(h.dirZ).toBeCloseTo(-1, 6)
    expect(h.surface).toBeCloseTo(11, 6)
  })

  it('is zero inside the lava and finds nothing out of reach', () => {
    const h = hit()
    expect(bankAt(sources, 10, 2, 20, h)).toBe(true)
    expect(h.distance).toBe(0)
    expect(bankAt(sources, 10, 30, 12, h)).toBe(false)
    expect(h.distance).toBeGreaterThan(1e6)
  })

  it('measures to a pool rim', () => {
    const h = hit()
    expect(bankAt(sources, 10, 60, 20, h)).toBe(true)
    expect(h.distance).toBeCloseTo(4, 6)
    expect(h.dirX).toBeCloseTo(-1, 6)
    expect(h.surface).toBe(20)
  })

  it('finds lava across the seam of a world that repeats', () => {
    const wrapped: BankSources = { strips: [], discs: [{ x: 95, z: 0, radius: 2, surface: 0 }], worldSize: 200 }
    const h = hit()
    expect(bankAt(wrapped, -99, 0, 20, h)).toBe(true)
    expect(h.distance).toBeCloseTo(4, 6)
    expect(h.dirX).toBeCloseTo(-1, 6)
  })
})

describe('the rolling field', () => {
  it('fits both live bank ranges in the terrain shader’s one available texture binding', () => {
    const field = new LavaBankField()
    field.setSources(sources)
    params.set(lavaBankStyle.def.id, 1)
    field.update(0, 0, 1)
    // Compile the actual fragment graph without a device or optional hardware features.
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    renderer.hasFeature = () => false
    try {
      for (const Builder of [WGSLNodeBuilder, GLSLNodeBuilder]) {
        // Three's typings omit these public node-builder methods.
        const builder = new Builder(new Object3D(), renderer) as unknown as {
          setShaderStage(stage: string): void
          flowStagesNode(node: ReturnType<typeof bankSample>, output: string): unknown
          uniforms: { fragment: { type: string; node: { value: unknown } }[] }
        }
        builder.setShaderStage('fragment')
        builder.flowStagesNode(bankSample(vec2(0, 0), float(47)), 'vec4')
        const textures = builder.uniforms.fragment.filter(u => u.type === 'texture').map(u => u.node.value)
        // WebGPU reads the field through the hill shade's sampler, which the lit ground binds anyway (core/sharedSampler.ts).
        expect(textures.filter(t => t !== landMap.value)).toEqual([field.texture])
      }
    } finally {
      field.dispose()
    }
  })

  it('refreshes a distant bank on entering and leaving Fire even at the same world size', () => {
    const field = new LavaBankField()
    const pool = { x: 0.25, z: 0.25, radius: 4, surface: 17 }
    const lake = { strips: [], discs: [pool], worldSize: 2048 }
    const x = pool.x + pool.radius + (BANK_NEAR_REACH + BANK_FAR_REACH) / 2
    params.set(lavaBankStyle.def.id, 1)
    for (const fire of [false, true, false]) {
      field.setSources(lake, fire)
      field.update(0, 0, 1)
      const sample = field.near.read(x, pool.z)
      expect(sample.surface).toBe(fire ? pool.surface : 0)
      expect(sample.dirX).toBe(fire ? -1 : 0)
    }
    field.dispose()
  })

  it('holds what bankAt answers, texel for texel, near and far', () => {
    const field = new LavaBankField()
    field.setSources(sources)
    params.set(lavaBankStyle.def.id, 1)
    expect(field.update(20, 5, 1)).toBeGreaterThan(0)
    const h = hit()
    for (const [x, z] of [[20.25, 9.25], [31.75, -7.25], [20.25, 0.25], [20.25, 40.25]] as const) {
      const got = field.near.read(x, z)
      const any = bankAt(sources, x, z, BANK_NEAR_REACH, h)
      expect(got.distance).toBeCloseTo(any ? h.distance : BANK_NEAR_REACH, 2)
      if (any && h.distance > 0.5) { expect(got.dirZ).toBeCloseTo(h.dirZ, 2); expect(got.surface).toBeCloseTo(h.surface, 1) }
    }
    const far = field.far.read(22, 18)
    expect(bankAt(sources, 22, 18, BANK_FAR_REACH, h)).toBe(true)
    expect(far.distance).toBeCloseTo(h.distance, 1)
    field.dispose()
  })

  it('writes nothing while the camera stays put and only new strips when it moves', () => {
    const field = new LavaBankField()
    field.setSources(sources)
    params.set(lavaBankStyle.def.id, 1)
    const whole = field.update(0, 0, 1)
    // The initial upload populates both bank resolutions in the shared 5-layer array binding (layer 2 holds optional Fire history, #685/#772; layers 3 and 4 Fire's fissures, #898).
    expect(field.texture.image.depth).toBe(5)
    expect([...field.texture.layerUpdates]).toEqual([0, 1])
    field.texture.clearLayerUpdates()
    expect(field.update(1, 1, 1)).toBe(0)
    expect(field.texture.layerUpdates.size).toBe(0)
    const moved = field.update(0 + 16 * BANK_NEAR_CELL + 1, 0, 1)
    expect(moved).toBeGreaterThan(0)
    expect(moved).toBeLessThan(whole / 4)
    expect([...field.texture.layerUpdates]).toEqual([0])
    field.dispose()
  })

  it('is written again only near lava that somebody poured, moved or dried up, and then holds what a new one would (#542)', () => {
    // The bug this catches: one brush stroke anywhere on Kalraith wrote the whole of both layers again and held a frame for 200 ms.
    params.set(lavaBankStyle.def.id, 1)
    const size = 2048, was: BankSources = { ...sources, worldSize: size }, [river] = sources.strips, [pool] = sources.discs
    const bent = river.points.map((p, i) => i === 2 ? { ...p, z: 14, y: 9 } : { ...p }), far = { x: 900, z: 900, radius: 9, surface: 4 }
    const texels = (field: LavaBankField) => { const { buffer, byteOffset, byteLength } = field.texture.image.data as Uint16Array; return Buffer.from(buffer, byteOffset, byteLength) }
    // Beside the seam too, where the lava lies on the other side of it.
    for (const over of [0, size]) for (const [name, now, most] of [
      ['the same lava, laid again', { ...was, strips: [{ half: river.half, points: river.points.map(p => ({ ...p })) }], discs: [{ ...pool }] }, 0],
      ['a pool poured half a world away', { ...was, discs: [pool, far] }, 0],
      ['a pool poured near by', { ...was, discs: [pool, { x: 30, z: 40, radius: 5, surface: 7 }] }, .3],
      ['a river turned at its end', { ...was, strips: [{ half: river.half, points: bent }] }, .5],
      ['a pool dried up', { ...was, discs: [] }, .3],
    ] as [string, BankSources, number][]) {
      const field = new LavaBankField(), fresh = new LavaBankField(), x = 20 + over, where = `${name}, camera at ${x}`
      field.setSources(was)
      const whole = field.update(x, 30, 1), written = field.setSources(now)
      expect(written, where).toBeLessThanOrEqual(whole * most)
      if (most) expect(written, where).toBeGreaterThan(0)
      expect(field.update(x, 30, 1), where).toBe(0)
      fresh.setSources(now); fresh.update(x, 30, 1)
      expect(texels(field).equals(texels(fresh)), `as a new one would, ${where}`).toBe(true)
      field.dispose(); fresh.dispose()
    }
  })

  it('is off, and reads nothing, with the setting at 0 or on a world with no lava', () => {
    const field = new LavaBankField()
    field.setSources(sources)
    params.set(lavaBankStyle.def.id, 0)
    expect(field.update(0, 0, 1)).toBe(0)
    const empty = new LavaBankField()
    params.set(lavaBankStyle.def.id, 2)
    expect(empty.active).toBe(false)
    expect(empty.update(0, 0, 1)).toBe(0)
    field.dispose(); empty.dispose()
  })

  it('streams only changed toroidal strips on WebGPU and keeps both layers bit-identical', () => {
    const field = new LavaBankField()
    field.setSources(sources)
    params.set(lavaBankStyle.def.id, 1)
    const layerLen = 256 * 256 * 4
    const gpuMirror = new Uint16Array(layerLen * field.texture.image.depth)
    let uploadedBytes = 0
    let lastVersion = -1
    const fakeTex = { id: 'bank-array' }
    const renderer = {
      backend: {
        isWebGPUBackend: true,
        has: (t: unknown) => t === field.texture,
        get: (t: unknown) => (t === field.texture ? { texture: fakeTex } : undefined),
        device: {
          queue: {
            writeTexture(
              dest: { texture: unknown; origin: { x: number; y: number; z: number } },
              data: ArrayBufferView,
              layout: { offset: number; bytesPerRow: number },
              size: { width: number; height: number; depthOrArrayLayers: number },
            ) {
              expect(dest.texture).toBe(fakeTex)
              expect(size.depthOrArrayLayers).toBe(1)
              const src = new Uint16Array(data.buffer, data.byteOffset + layout.offset)
              const rowU16 = layout.bytesPerRow >>> 1
              const layerOff = dest.origin.z * layerLen
              for (let r = 0; r < size.height; r++) {
                const srcRow = r * rowU16
                const dstRow = layerOff + ((dest.origin.y + r) * 256 + dest.origin.x) * 4
                gpuMirror.set(src.subarray(srcRow, srcRow + size.width * 4), dstRow)
              }
              uploadedBytes += size.width * size.height * 8
            },
          },
        },
      },
    }
    const syncFullIfThree = () => {
      if (field.texture.version !== lastVersion) {
        lastVersion = field.texture.version
        gpuMirror.set(field.texture.image.data as Uint16Array)
      }
    }
    // Initial full populate through Three, then steady-state sub-rect streaming on WebGPU.
    field.update(0, 0, 1)
    syncFullIfThree()
    field.upload(renderer)
    expect(gpuMirror).toEqual(field.texture.image.data)

    uploadedBytes = 0
    const vBefore = field.texture.version
    // 4 normal driving scrolls across toroidal wrap boundaries: far smaller than 4 x 512 KB full layer uploads.
    for (const [x, z] of [[12, 12], [28, 28], [48, 48], [64, 64]] as const) {
      field.update(x, z, 1)
      field.upload(renderer)
      expect(gpuMirror).toEqual(field.texture.image.data)
    }
    expect(field.texture.version).toBe(vBefore)
    expect(uploadedBytes).toBeLessThan(700 * 1024)
    // Far teleports and wrap jumps also stay bit-identical.
    for (const [x, z] of [[-10, -25], [600, 600], [20, 5]] as const) {
      field.update(x, z, 1)
      field.upload(renderer)
      expect(gpuMirror).toEqual(field.texture.image.data)
    }
    expect(field.texture.version).toBe(vBefore)
    field.dispose()
  })

  it('caps per-frame texel work to one single-axis strip during diagonal driving while keeping the full near range bit-exact (#1350)', () => {
    const random = (n: number) => (Math.imul(n + 1, 2654435761) >>> 0) / 2 ** 32
    const volcanicLike: BankSources = {
      strips: Array.from({ length: 12 }, (_, k) => ({
        half: 3 + 4 * random(k),
        points: Array.from({ length: 40 }, (_, i) => ({
          x: -20 + k * 12 + i * 4.5,
          y: 12 + 4 * random(k + i),
          z: -20 + k * 11 + i * 4.2 + 8 * Math.sin(i * 0.35 + k),
        })),
      })),
      discs: Array.from({ length: 6 }, (_, k) => ({
        x: 20 + k * 25,
        z: 30 + k * 20,
        radius: 6 + 10 * random(k + 90),
        surface: 14 + k,
      })),
      worldSize: 1200,
    }
    const field = new LavaBankField()
    field.setSources(volcanicLike)
    params.set(lavaBankStyle.def.id, 1)
    const half = DataUtils.toHalfFloat
    const data = field.texture.image.data as Uint16Array
    const h = hit()
    // Start at the #1350 Fire road position and drive 60 m diagonally at 15 m/s (heading 0.79 rad, 60 fps).
    let x = 43.3, z = 63.4
    const fx = -Math.sin(0.79), fz = -Math.cos(0.79)
    const stepM = 15 / 60
    field.update(x, z, 1)
    let maxWritten = 0, rollFrames = 0, checked = 0, wrong = 0
    for (let f = 0; f < 240; f++) {
      x += fx * stepM
      z += fz * stepM
      const written = field.update(x, z, 1)
      if (written > 0) rollFrames++
      if (written > maxWritten) maxWritten = written
      // Every 40 frames, verify the full visible near range (BANK_NEAR_RANGE = 52 m) has zero stale texels.
      if (f % 40 === 39) {
        const halfCells = Math.ceil(BANK_NEAR_RANGE / BANK_NEAR_CELL)
        const cx = Math.floor(x / BANK_NEAR_CELL), cz = Math.floor(z / BANK_NEAR_CELL)
        for (let dz = -halfCells; dz <= halfCells; dz += 7) {
          for (let dx = -halfCells; dx <= halfCells; dx += 7) {
            const ix = cx + dx, iz = cz + dz
            const wx = (ix + 0.5) * BANK_NEAR_CELL, wz = (iz + 0.5) * BANK_NEAR_CELL
            if (Math.hypot(wx - x, wz - z) > BANK_NEAR_RANGE) continue
            const any = bankAt(volcanicLike, wx, wz, BANK_NEAR_REACH, h)
            const o = (((iz & 255) * 256) + (ix & 255)) * 4
            const want = any ? [h.distance, h.dirX, h.dirZ, h.surface] : [BANK_NEAR_REACH, 0, 0, 0]
            checked++
            if (want.some((v, k) => data[o + k] !== half(v))) wrong++
          }
        }
      }
    }
    expect(rollFrames).toBeGreaterThan(10)
    // At most one single-axis strip (4..5 texels wide x 256) per driving frame instead of 7,936 texels.
    expect(maxWritten).toBeLessThanOrEqual(256 * (BANK_ROLL_HYSTERESIS + 1))
    expect(checked).toBeGreaterThan(500)
    expect(wrong).toBe(0)
    field.dispose()
  })

  it('stays bit-identical to bankAt in local-contact mode (#685) including wrapping seams', () => {
    const prev = lavaContactLocal.value
    lavaContactLocal.value = true
    const field = new LavaBankField()
    const overlapping: BankSources = {
      strips: [{ points: [{ x: 1185, y: 12, z: 5 }, { x: 1205, y: 15, z: 5 }], half: 6 }],
      discs: [{ x: 1196, z: 5, radius: 7, surface: 18 }],
      worldSize: 1200,
    }
    try {
      field.setSources(overlapping)
      params.set(lavaBankStyle.def.id, 1)
      field.update(1198, 5, 1)
      const half = DataUtils.toHalfFloat
      const data = field.texture.image.data as Uint16Array
      const h = hit()
      const ox = Math.floor(1198 / BANK_NEAR_CELL) - 128, oz = Math.floor(5 / BANK_NEAR_CELL) - 128
      let insideHits = 0, wrong = 0
      for (let iz = oz; iz < oz + 256; iz += 2) {
        for (let ix = ox; ix < ox + 256; ix += 2) {
          const any = bankAt(overlapping, (ix + 0.5) * BANK_NEAR_CELL, (iz + 0.5) * BANK_NEAR_CELL, BANK_NEAR_REACH, h)
          if (any && (h.inside ?? 0) > 0) insideHits++
          const o = (((iz & 255) * 256) + (ix & 255)) * 4
          const want = any
            ? [h.distance, h.dirX, h.dirZ, (h.inside ?? 0) > 0 ? h.insideSurface! : h.surface]
            : [BANK_NEAR_REACH, 0, 0, 0]
          if (want.some((v, k) => data[o + k] !== half(v))) wrong++
        }
      }
      expect(insideHits).toBeGreaterThan(100)
      expect(wrong).toBe(0)
    } finally {
      lavaContactLocal.value = prev
      field.dispose()
    }
  })
})

describe('the first fill, behind the loading cover (#1343)', () => {
  // Forty rivers and a dozen pools on a world that repeats, thick enough that most tiles have several within reach.
  const random = (n: number) => (Math.imul(n + 1, 2654435761) >>> 0) / 2 ** 32
  const many: BankSources = {
    strips: Array.from({ length: 40 }, (_, k) => ({
      half: 2 + 5 * random(k), points: Array.from({ length: 9 }, (_, i) => ({ x: 1200 * random(k + 50) + i * 14, y: 5 + 9 * random(k + i), z: 1200 * random(k + 90) + 40 * random(k * 9 + i + 200) })),
    })),
    discs: Array.from({ length: 12 }, (_, k) => ({ x: 1200 * random(k + 700), z: 1200 * random(k + 800), radius: 4 + 20 * random(k + 900), surface: 20 * random(k) })),
    worldSize: 1200,
  }
  const start = () => {
    params.set(lavaBankStyle.def.id, 1)
    const field = new LavaBankField()
    field.setSources(many)
    return field
  }
  const texels = (field: LavaBankField) => Array.from(field.texture.image.data as Uint16Array)
  /** Finish what is begun and leave it to `after` pieces if given. */
  const fill = (field: LavaBankField, x: number, z: number, after = Infinity) => {
    const job = field.fillSteps(x, z)
    for (let i = 0; i < after && !job.next().done; i++) { /* a tile */ }
    return job
  }

  it('holds at every spot what the whole of the lava says there, across the seam too', () => {
    const field = start(), h = hit(), half = DataUtils.toHalfFloat, data = field.texture.image.data as Uint16Array
    for (const [x, z] of [[600, 600], [3, 1195]]) {
      field.update(x, z, 1)
      let wrong = 0, near = 0
      for (const [layer, cell, reach] of [[0, BANK_NEAR_CELL, BANK_NEAR_REACH], [1, BANK_FAR_CELL, BANK_FAR_REACH]]) {
        const ox = Math.floor(x / cell) - 128, oz = Math.floor(z / cell) - 128
        for (let iz = oz; iz < oz + 256; iz += 3) for (let ix = ox; ix < ox + 256; ix++) {
          const any = bankAt(many, (ix + .5) * cell, (iz + .5) * cell, reach, h), o = (layer * 65536 + (iz & 255) * 256 + (ix & 255)) * 4
          const want = any ? [h.distance, h.dirX, h.dirZ, h.surface] : [reach, 0, 0, 0]
          if (any) near++
          if (want.some((v, k) => data[o + k] !== half(v))) wrong++
        }
      }
      expect(near).toBeGreaterThan(1000)
      expect(wrong).toBe(0)
    }
    field.dispose()
  })

  it('leaves nothing to write in the first frame of play, and holds the same', async () => {
    const ahead = start(), plain = start()
    await new LateJob(ahead.fillSteps(600, 600)).covered(async () => {}, 'x', 0)
    expect(ahead.update(601, 601, 1)).toBe(0)
    plain.update(600, 600, 1)
    expect(texels(ahead)).toEqual(texels(plain))
    ahead.dispose(); plain.dispose()
  })

  it('writes and uploads the whole again when play opens in the middle of it', () => {
    const half = start(), plain = start()
    const job = fill(half, 600, 600, 150)
    half.texture.clearLayerUpdates()
    expect(half.update(600, 600, 1)).toBe(2 * 256 * 256)
    expect([...half.texture.layerUpdates]).toEqual([0, 1])
    // What is left of the fill writes nothing over it.
    expect(job.next().done && half.update(600, 600, 1)).toBe(0)
    plain.update(600, 600, 1)
    expect(texels(half)).toEqual(texels(plain))
    // The same over a window that stood elsewhere, and on a world that is left.
    fill(half, 900, 600, 20)
    half.update(600, 600, 1)
    expect(texels(half)).toEqual(texels(plain))
    const left = fill(half, 300, 300, 20)
    half.setSources({ strips: [], discs: [], worldSize: 1200 })
    const blank = texels(half)
    while (!left.next().done) { /* the rest, if there were one */ }
    expect(texels(half)).toEqual(blank)
    half.dispose(); plain.dispose()
  })
})

describe('the setting and its looks', () => {
  it('ships on in production and beta, as a client setting', () => {
    expect(lavaBankStyle.def).toMatchObject({ default: 1, scope: 'client', min: 0, max: 3 })
  })

  it('is every number 0 with the setting off', () => {
    params.set(lavaBankStyle.def.id, 0)
    const look = bankLookNow()
    expect(bankStyleNow()).toBe(0)
    for (const key of ['crustDepth', 'crustCover', 'sinter', 'scorchDark', 'bounce', 'margin', 'rocks', 'embers', 'fumes'] as const) expect(look[key]).toBe(0)
    expect(bankMarginNow()).toBe(0)
    expect(rockShareNow()).toBe(0)
    expect(emberShareNow()).toEqual({ embers: 0, fumes: 0 })
  })

  it('has three looks that differ, each a finite row of numbers', () => {
    expect(BANK_LOOKS).toHaveLength(3)
    for (const look of BANK_LOOKS) for (const v of Object.values(look)) expect(Number.isFinite(v)).toBe(true)
    const rows = BANK_LOOKS.map(look => JSON.stringify(look))
    expect(new Set(rows).size).toBe(3)
    // Obsidian Scorch glows hardest on the banks; Smoldering Caldera carries the most stones, embers and fumes.
    expect(BANK_LOOKS[1].bounce).toBeGreaterThan(BANK_LOOKS[0].bounce)
    expect(BANK_LOOKS[2].rocks).toBeGreaterThan(BANK_LOOKS[0].rocks)
    expect(BANK_LOOKS[2].embers).toBeGreaterThan(BANK_LOOKS[1].embers)
  })

  it('takes whatever the setting holds as one of the four', () => {
    for (const [value, style] of [[-3, 0], [0.4, 0], [1.6, 2], [9, 3]] as const) {
      lavaBankStyle.value = value
      expect(bankStyleNow()).toBe(style)
    }
    lavaBankStyle.value = Number.NaN
    expect(bankStyleNow()).toBe(0)
  })

  it('changes a look by numbers alone: the lava material is not rebuilt', () => {
    const lava = createLavaMaterial({ river: true, shoreline: true })
    const version = lava.material.version
    for (const style of [1, 2, 3, 0, 2]) { params.set(lavaBankStyle.def.id, style); lava.update(0.016) }
    expect(lava.material.version).toBe(version)
    lava.material.dispose()
  })

  it('gives the stones and the embers none at Minimal and Low and the look its own from High', () => {
    for (const id of [lavaBankRocks.def.id, lavaBankEmbers.def.id]) {
      expect(presetCell(id, 0)).toBe(0)
      expect(presetCell(id, 1)).toBe(0)
      expect(Number(presetCell(id, 2))).toBeGreaterThan(0)
      expect(presetCell(id, 3)).toBeUndefined()
    }
  })
})

describe('the plant-free margin', () => {
  it('keeps every plant out of the nearest ground and lets all in beyond the margin', () => {
    params.set(lavaBankStyle.def.id, 1)
    const margin = bankMarginNow()
    expect(margin).toBeGreaterThan(2)
    expect(margin).toBeLessThan(4.5)
    for (let ragged = 0; ragged <= 1; ragged += 0.1) {
      expect(bankAllowsPlant(margin * 0.6, margin, ragged)).toBe(false)
      expect(bankAllowsPlant(margin * 1.23, margin, ragged)).toBe(true)
    }
    // Between them the edge is ragged: some places grow, some do not.
    expect(bankAllowsPlant(margin * 0.9, margin, 0)).toBe(true)
    expect(bankAllowsPlant(margin * 0.9, margin, 1)).toBe(false)
  })

  it('lets everything grow with the setting off, and scales with the slider', () => {
    params.set(lavaBankStyle.def.id, 0)
    expect(bankAllowsPlant(0, bankMarginNow(), 0.5)).toBe(true)
    params.set(lavaBankStyle.def.id, 3)
    const whole = bankMarginNow()
    params.set(lavaBankMargin.def.id, 0.5)
    expect(bankMarginNow()).toBeCloseTo(whole * 0.5, 6)
  })
})

// A channel 3 m deep under the river above: the ground rises through the lava 3.2 m from its line.
const channel: BankGround = {
  size: 0,
  heightAt: (x, z) => Math.min(14, 10 + (Math.abs(z) - 3.2) * 1.1) + (x > 100 ? 0.02 * (x - 100) : 0),
  roadDistanceAt: (x) => Math.abs(x - 40),
}

describe('lobes and clinker', () => {
  it('finds where the ground comes up through the lava', () => {
    expect(bankContact(channel, 0, 0, 0, 1, 10, 0, 8)).toBeCloseTo(3.2, 1)
    // A wall of dry ground at the start is no bank, and neither is a channel that never rises.
    expect(bankContact(channel, 0, 0, 0, 1, 5, 0, 8)).toBe(-1)
    expect(bankContact({ ...channel, heightAt: () => 0 }, 0, 0, 0, 1, 10, 0, 8)).toBe(-1)
  })

  it('plants the same stones for the same world, on the bank, sunk into it, off the road', () => {
    const river: BankSources = { strips: sources.strips, discs: [], worldSize: 0 }
    const stones = plantBankStones(river, channel, 7)
    expect(stones.length).toBeGreaterThan(60)
    expect(plantBankStones(river, channel, 7)).toEqual(stones)
    expect(plantBankStones(river, channel, 8)).not.toEqual(stones)
    for (const s of stones) {
      for (const v of Object.values(s)) expect(Number.isFinite(v)).toBe(true)
      // Beside the contact, never out in the lava and never far up the bank.
      expect(Math.abs(s.z)).toBeGreaterThan(2.4)
      expect(Math.abs(s.z)).toBeLessThan(8.5)
      expect(s.y).toBeLessThan(channel.heightAt(s.x, s.z))
      expect(Math.abs(s.x - 40)).toBeGreaterThanOrEqual(9)
      expect(s.rank).toBeGreaterThanOrEqual(0)
      expect(s.rank).toBeLessThanOrEqual(1)
      // Knee high at most: a levee, not a wall.
      expect(s.sy).toBeLessThanOrEqual(0.81)
    }
  })

  // The bug these two catch: a brush stroke anywhere planted every bank in the world again, 0.6 s of one frame on a
  // phone (#542), or, with that mended, stones left hanging where a stroke moved their bank.
  it('plants again only the banks a brush stroke reached, and ends with the stones a new world would have', () => {
    const size = 1024
    let lift = 0
    const ground: BankGround = {
      ...channel, size,
      heightAt: (x, z) => {
        const d = Math.hypot(x, z - 60)
        return d < 25 ? Math.min(24, 20 + (d - 6.3) * 1.1) + lift : channel.heightAt(x, z)
      },
    }
    const from = (s: BankSources) => { const r = new LavaBankRocks(new Object3D()); r.rebuild(s, ground, 7); return r }
    const touched = (x: number, z: number, reach: number) => { const t = new GroundTiles(size); t.cover(x, z, reach); return t }
    const rocks = from(sources), first = new Set(rocks['stones']), meshes = [...rocks.group.children]
    drain(rocks.rebuildSteps(sources, ground, 7, touched(400, 400, 30)))
    expect(rocks['stones'].filter(s => !first.has(s)), 'a stroke far from the lava').toEqual([])

    lift = 0.2
    const job = rocks.rebuildSteps(sources, ground, 7, touched(0, 60, 25)), standing = rocks['stones']
    let steps = 0
    while (!job.next().done) { steps++; expect(rocks['stones'], 'the old ones stand until the new are whole').toBe(standing) }
    expect(steps).toBeGreaterThan(4)
    const byPool = rocks['stones'].filter(s => s.z > 30), byRiver = rocks['stones'].filter(s => s.z < 30)
    expect(byPool.length).toBeGreaterThan(10)
    expect(byRiver.length).toBeGreaterThan(60)
    expect(byPool.some(s => first.has(s))).toBe(false)
    expect(byRiver.every(s => first.has(s))).toBe(true)
    expect(rocks['stones']).toEqual(from(sources)['stones'])
    expect(rocks['poses']).toEqual(from(sources)['poses'])
    expect(rocks.group.children.every((mesh, i) => mesh === meshes[i]), 'in the same meshes').toBe(true)

    // Lava that somebody poured, and lava that dried up, with no stroke near either.
    for (const now of [{ ...sources, discs: [...sources.discs, { x: 0, z: -80, radius: 5, surface: 13.5 }] }, { ...sources, discs: [] }]) {
      drain(rocks.rebuildSteps(now, ground, 7, new GroundTiles(size)))
      expect(rocks['stones']).toEqual(from(now)['stones'])
    }
  })

  // The masked edge of the stones is built under the entry's cover (#1477). A stroke that threw its material or its last
  // mesh away would build it again in front of the player.
  it('asks for no new edge shader when a stroke empties a pool, an undo fills it, or lava outgrows the meshes', () => {
    const size = 1024, ground: BankGround = { ...channel, size }, none: BankSources = { strips: [], discs: [], worldSize: size }
    const scene = new Scene(), asked: Mesh[] = [], camera = new PerspectiveCamera()
    lodWarmers.set(scene, { worldInView: true, warmHiddenMeshes: (meshes, ready) => { asked.push(...meshes); ready(); return () => {} } })
    camera.position.set(0, 30, 40); camera.lookAt(0, 10, 0); camera.updateMatrixWorld()
    const rocks = new LavaBankRocks(scene), masked = (m: Mesh) => !!(m.material as MeshStandardNodeMaterial).maskNode
    const edges = () => (rocks.group.children as Mesh[]).filter(masked)
    rocks.rebuild({ ...sources, worldSize: size }, ground, 7)
    const [covered] = [...rocks.precompileMeshes()].filter(masked), first = edges(), surface = covered.material as MeshStandardNodeMaterial
    expect(first).toContain(covered)
    let lost = 0
    const disposed = [...first, surface] as unknown as { addEventListener(type: 'dispose', listener: () => void): void }[]
    for (const thing of disposed) thing.addEventListener('dispose', () => { lost++ })
    rocks.update(1 / 60, camera)
    expect(asked.every(mesh => mesh.material === surface), 'play starts the ring with what the entry built').toBe(true)
    const before = asked.length
    expect(before).toBeGreaterThan(0)

    for (const now of [none, { ...sources, worldSize: size }, none, { ...sources, worldSize: size }]) {
      drain(rocks.rebuildSteps(now, ground, 7, new GroundTiles(size)))
      rocks.update(1 / 60, camera)
      expect(rocks.planted > 0).toBe(now !== none)
      expect(edges(), 'the same edge meshes').toEqual(first)
    }
    expect([asked.length - before, lost]).toEqual([0, 0])

    // More lava than the meshes hold: new meshes, on the shader already built.
    const long = { half: 4, points: Array.from({ length: 60 }, (_, i) => ({ ...sources.strips[0].points[0], x: -480 + i * 16, z: 200 })) }
    const stones = rocks.planted
    drain(rocks.rebuildSteps({ strips: [...sources.strips, long], discs: sources.discs, worldSize: size }, { ...ground, heightAt: (x, z) => channel.heightAt(x, z > 100 ? z - 200 : z) }, 7, new GroundTiles(size)))
    expect(rocks.planted, 'past the tenth to spare').toBeGreaterThan(stones * 1.1 + 64)
    rocks.update(1 / 60, camera)
    expect(edges().some(mesh => first.includes(mesh))).toBe(false)
    expect(edges().concat(asked).every(mesh => mesh.material === surface)).toBe(true)
    expect(lost, 'the old edge waits until a new one holds the shader (retire.ts)').toBe(0)
    rocks.dispose()
    clearRetired()
  })

  it('keeps up with one stroke after another while the stones of the first are still being planted', async () => {
    applyPlanet('volcanic', 4)
    snapSeaLevel()
    const data = generateTerrain(4, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data), water = new Volcanics(new Scene(), sampler)
    const stones = (v: Volcanics) => v['bankRocks']!['stones']
    /** The world with the ground round one pool lifted half a metre. */
    const lifted = (was: TerrainData, pool: { x: number; z: number; radius: number }): TerrainData => {
      const heights = was.heights.slice(), n = was.resolution
      for (let k = 0; k < heights.length; k++) {
        const x = (k % n) * was.cell - was.size / 2, z = Math.floor(k / n) * was.cell - was.size / 2
        if (Math.hypot(x - pool.x, z - pool.z) < pool.radius + 12) heights[k] += 0.5
      }
      return { ...was, heights }
    }
    try {
      water.renderUpdate(1 / 60)
      const first = stones(water)
      expect(first.length).toBeGreaterThan(100)
      for (const pool of data.lava.pools.slice(0, 2)) {
        const next = lifted(sampler.data, pool), changed = changedGround(sampler.data, next)
        sampler.data = next
        water.rebuild(changed)
        water.renderUpdate(1 / 60)
        expect(stones(water), 'none planted in the frame of the stroke').toBe(first)
      }
      for (let i = 0; i < 2000 && !water['stonesJob']!.done; i++) await nextFrame()
      const fresh = new Volcanics(new Scene(), sampler)
      try {
        fresh.renderUpdate(1 / 60)
        expect(stones(water)).toEqual(stones(fresh))
      } finally { fresh.dispose() }
      const kept = new Set(first), same = stones(water).filter(s => kept.has(s)).length
      expect(same).toBeGreaterThan(0)
      expect(same).toBeLessThan(first.length)
    } finally { water.dispose() }
  })

  it('draws a share of them that follows the look and the slider', () => {
    params.set(lavaBankStyle.def.id, 1)
    expect(rockShareNow()).toBeCloseTo(BANK_LOOKS[0].rocks, 6)
    params.set(lavaBankStyle.def.id, 3)
    expect(rockShareNow()).toBeCloseTo(1, 6)
    params.set(lavaBankRocks.def.id, 0.5)
    expect(rockShareNow()).toBeCloseTo(0.5, 6)
    params.set(lavaBankRocks.def.id, 0)
    expect(rockShareNow()).toBe(0)
  })

  // The covered preparation plants a few stand-in stones so the shader is built early, then plants the world's own.
  // Freed in the swap, the stand-ins took the shader with them, and the first stone the player saw built it again
  // in play (#1058). The masked edge stones have a shader of their own, and need the same (#1477).
  it.each(['whole', 'edge'])('keeps the %s stand-in stones until the real ones hold their shader', which => {
    const rocks = new LavaBankRocks(new Object3D())
    rocks.rebuild({ strips: [], discs: [{ x: 0, z: 0, radius: 2, surface: 1 }], worldSize: 64 }, { size: 64, heightAt: () => 0, roadDistanceAt: () => 1e6 }, 1)
    const prepared = () => [...rocks.precompileMeshes()].filter(m => !!(m.material as MeshStandardNodeMaterial).maskNode === (which === 'edge'))
    const [standIn] = prepared()
    let freed = false
    standIn.addEventListener('dispose' as never, () => { freed = true })
    const shader = { usedTimes: 1 }, drawn = { object: standIn }
    const renderer: RetireRenderer = {
      _objects: { _renderObjects: new Set([drawn]) },
      _nodes: { has: o => o === drawn, get: () => ({ nodeBuilderState: shader }), nodeBuilderCache: new Map([['stones', shader]]) },
    }
    rocks.rebuild({ strips: sources.strips, discs: [], worldSize: 0 }, channel, 7)
    expect(rocks.planted).toBeGreaterThan(60)
    const [real] = prepared()
    expect(real.material, 'the same surface, or its shader is built again').toBe(standIn.material)
    expect(real.receiveShadow).toBe(standIn.receiveShadow)
    expect(Object.keys(real.geometry.attributes).sort()).toEqual(Object.keys(standIn.geometry.attributes).sort())
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired(renderer)
    expect(freed).toBe(false)
    shader.usedTimes = 2 // a real stone has drawn with it
    for (let i = 0; i < KEPT_SWEEP_FRAMES; i++) freeRetired(renderer)
    expect(freed).toBe(true)
    rocks.dispose()
    clearRetired()
  })
})

describe('embers and fumes', () => {
  it('rise from places on the bank near the camera, the same places as the camera moves', () => {
    const here = emberSites(sources, 0, 0, 40, EMBER_MAX)
    expect(here.length).toBeGreaterThan(10)
    expect(here.length).toBeLessThanOrEqual(EMBER_MAX)
    for (const s of here) expect(Math.hypot(s.x, s.z)).toBeLessThanOrEqual(40)
    for (let i = 1; i < here.length; i++) expect(here[i].rank).toBeGreaterThanOrEqual(here[i - 1].rank)
    // A place seen from both spots keeps its rank and its seed.
    const there = emberSites(sources, 6, 0, 40, 1000)
    const all = emberSites(sources, 0, 0, 40, 1000)
    let shared = 0
    for (const a of all) {
      const b = there.find(s => s.x === a.x && s.z === a.z)
      if (b) { shared++; expect(b.rank).toBe(a.rank); expect(b.seed).toBe(a.seed) }
    }
    expect(shared).toBeGreaterThan(10)
  })

  it('are dark when they leave the bank and when they go out, and never fall', () => {
    const at = { x: 0, y: 0, z: 0, light: 0 }
    emberAt(0, 0.4, at); expect(at.light).toBe(0); expect(at.y).toBe(0)
    emberAt(1, 0.4, at); expect(at.light).toBeCloseTo(0, 6)
    let last = 0, brightest = 0
    for (let age = 0; age <= 1.0001; age += 0.05) {
      emberAt(age, 0.4, at)
      expect(at.y).toBeGreaterThanOrEqual(last - 1e-9)
      last = at.y
      brightest = Math.max(brightest, at.light)
      expect(Number.isFinite(at.x + at.y + at.z + at.light)).toBe(true)
    }
    expect(brightest).toBeGreaterThan(0.9)
    expect(last).toBeLessThan(3)
  })

  it('show a share that follows the look and the slider', () => {
    params.set(lavaBankStyle.def.id, 3)
    expect(emberShareNow().embers).toBeCloseTo(1, 6)
    params.set(lavaBankEmbers.def.id, 0.5)
    expect(emberShareNow().embers).toBeCloseTo(0.5, 6)
    params.set(lavaBankStyle.def.id, 2)
    expect(emberShareNow().fumes).toBeLessThan(emberShareNow().embers)
  })

  it('shares one shader material and quad geometry across embers and fumes, selecting mode per object', () => {
    const parent = new Object3D()
    const fx = new LavaBankEmbers(parent)
    try {
      expect(fx.embers.material).toBe(fx.fumes.material)
      expect(fx.embers.geometry).toBe(fx.fumes.geometry)
      const isFume = fx.embers.material.userData.lavaFumeUniform as { value: number; update(frame: unknown): void }
      isFume.update({ object: fx.embers })
      expect(isFume.value).toBe(0)
      isFume.update({ object: fx.fumes })
      expect(isFume.value).toBe(1)
      for (const [lang, Builder] of [['wgsl', WGSLNodeBuilder], ['glsl', GLSLNodeBuilder]] as const) {
        const { vertex, fragment } = buildStages(fx.embers, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang), `LavaBankEmbers (${lang})`).toEqual([])
      }
    } finally {
      fx.dispose()
    }
  })
})
