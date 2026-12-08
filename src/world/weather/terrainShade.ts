/**
 * Terrain shade: how high the land's own shadow stands over every part of the world, for
 * anything that lights the air (the volumetric fog, src/fx/post/volumetricFog.ts, issue 328).
 *
 * The terrain does not cast into the sun's shadow maps (terrain/mesh.ts), so a ridge leaves no
 * shadow there for the air to read. This is that shadow, as one number per cell: the height
 * below which a point over that cell has land between it and the sun. A point is in sunlight
 * when it is above it.
 *
 *   H(c) = max( ground(c), H(next cell toward the sun) - what the sun's ray climbs on the way )
 *
 * so one pass over the grid from the sunward side gives every cell its shadow, whatever cast
 * it: no ray is marched. The world wraps, so the pass goes round twice. The ray climbs by the
 * sun's pitch and, on a round planet, by the ground falling away under it (d^2 / 2R), which
 * ends a low sun's shadow where the planet's curve would, not on the far side of the tile.
 *
 * Generated on the CPU from the terrain (256 x 256 cells over the wrapping tile), swept again
 * when the light has moved a third of a degree, and uploaded as one small texture. Nothing is
 * shipped as an image, and nothing is computed unless something asks (refresh).
 *
 * The land shadow (issue 357) is the same field read by surfaces: a volcano or a ridge throws
 * its shadow across the ground, the sea and whatever stands on them, out to where the planet
 * curves away. Beside the shadow's top the texture holds the ground, how far the shadow stands
 * clear of it, and the share of the cells round about that are in shadow, both smoothed over a
 * few cells (blurShade). The ground is shaded where more than half of that neighbourhood is:
 * so lit ground never shades itself whatever the cells miss of it, a shadow's edge is a soft
 * curve where the cells alone would draw steps, and the sunward side of a crest stays lit. What
 * stands taller than the shadow's clearance has its top in the sun. One texture read. `landSunlightHere` is the lookup; the sun's shadow node takes the lesser of it and the
 * cascades (Environment.ts), so a monolith's shadow inside a mountain's is not darkened twice.
 *
 * Under a low sun most of a world's light is the sky's, and the brightest of that sky is the
 * glow round the sun, which the mountain hides as well. So the shadow also takes a share of
 * the sky's light (light.landShadowSky, `landSkylightHere` on the hemisphere light): without
 * it a volcano's shadow at sunset does not show at all.
 * light.landShadow is the preview switch (0 in production, 1 in beta) and PRESET_TABLE keeps it
 * off at Minimal and Low.
 */
import { longFrames } from '../../core/longFrames'
import * as THREE from 'three/webgpu'
import { Fn, If, clamp, float, max, positionWorld, renderGroup, texture, uniform } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import type { Terrain } from '../Terrain'
import { curveFactor } from '../curve'
import { shaftLook } from './shaftLooks'

type N = any // TSL node

export const SHADE_CELLS = 256
/** The light must move this far (cosine of a third of a degree) before the shade is swept again. */
const RESWEEP_COS = Math.cos((0.33 * Math.PI) / 180)
/** Least time between sweeps, so a fast day clock cannot sweep every frame. */
const RESWEEP_MS = 200

const light = { group: 'Light', scope: 'client' } as const
/** The preview switch. Part of the sun's shadow graph, so it is applied behind the settings veil. */
export const landShadow = defineParam({ ...light, id: 'light.landShadow', label: 'Land shadows: mountains and volcanoes shade the world (preview)', default: 0, betaDefault: 1, min: 0, max: 1, step: 1, deferred: true })
export const landShadowStrength = defineParam({ ...light, id: 'light.landShadowStrength', label: 'Land shadow strength', default: 0.86, min: 0, max: 1, step: 0.01 })
/** Metres along the ground over which a land shadow's edge goes from sunlight to shade. */
export const landShadowSoftness = defineParam({ ...light, id: 'light.landShadowSoftness', label: 'Land shadow edge softness (m)', default: 36, min: 4, max: 80, step: 1 })
/** Share of the sky's light a full land shadow takes: the mountain hides the bright sky round a low sun too. */
export const landShadowSky = defineParam({ ...light, id: 'light.landShadowSky', label: 'Land shadow: share of sky light taken', default: 0.48, min: 0, max: 0.85, step: 0.01 })
/** The sea in a land shadow keeps this share of its body colour: its sunlit scattering is gone, the sky's reflection is not. */
export const LAND_SHADE_SEA = 0.5
/** The least height a shadow's top fades over, metres: under it the cells show as steps along an edge. */
export const LAND_SOFT_LEAST = 5
/** The most a land shadow takes of the sun, whatever the sliders and the look say: shade is never black. */
export const LAND_SHADOW_MOST = 0.97

/**
 * How much of the sun a land shadow takes, 0 to LAND_SHADOW_MOST. `lightY` is the sine of the
 * light's height: the shadow fades out as the light sets, when the whole world is in the
 * planet's own shadow. Anything not finite reads as no shadow.
 */
export function landShadowAmount(on: number, strength: number, lightY: number, lookScale = 1): number {
  if (!(on > 0) || !(lightY > 0)) return 0
  const up = Math.min(1, lightY / 0.03)
  const amount = strength * lookScale * up * up * (3 - 2 * up)
  return Number.isFinite(amount) ? Math.min(LAND_SHADOW_MOST, Math.max(0, amount)) : 0
}

/** The height over which a shadow's top fades, for an edge `metres` wide along the ground under a light at `lightY`. */
export function landShadowSoftHeight(metres: number, lightY: number): number {
  const y = Math.min(1, Math.max(0, Number.isFinite(lightY) ? lightY : 0))
  const pitch = y / Math.sqrt(Math.max(1e-6, 1 - y * y))
  const soft = metres * pitch
  return Number.isFinite(soft) ? Math.min(14, Math.max(LAND_SOFT_LEAST, soft)) : LAND_SOFT_LEAST
}

/** Shares of a cell's neighbourhood in shadow between which the ground under it goes from sunlight to shade. */
export const LAND_EDGE_FROM = 0.35, LAND_EDGE_TO = 0.7
const ramp = (from: number, to: number, x: number) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t) }
/**
 * Share of sunlight at a point `height` high over coarse ground `ground`, where `covered` of the
 * cells round about are in shadow and the shadow stands `clearance` over the ground.
 */
export function landSunlightAt(covered: number, clearance: number, ground: number, height: number, soft: number, amount: number): number {
  const under = ramp(0, Math.max(1e-3, soft), clearance + soft - Math.max(height - ground, 0))
  return 1 - amount * ramp(LAND_EDGE_FROM, LAND_EDGE_TO, covered) * under
}

// What surfaces read. One world is drawn at a time: its shade publishes itself here, so the
// sea, the sun's shadow node and anything else can ask without being handed an Environment.
const blank = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType)
blank.name = 'Terrain shade stand-in'
blank.needsUpdate = true
const published = { amount: 0, sky: 0, soft: 4, invSize: 1 / 2048 }
const landMap = texture(blank) as N
const landAmount = uniform(0).setGroup(renderGroup).onRenderUpdate(() => published.amount) as N
const landSky = uniform(0).setGroup(renderGroup).onRenderUpdate(() => published.sky) as N
const landSoft = uniform(4).setGroup(renderGroup).onRenderUpdate(() => published.soft) as N
const landInvSoft = uniform(0.25).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, published.soft)) as N
const landInvSize = uniform(1 / 2048).setGroup(renderGroup).onRenderUpdate(() => published.invSize) as N
const LAND_EDGE_INV_SPAN = 1 / (LAND_EDGE_TO - LAND_EDGE_FROM)

/** The land shadow's strength now, 0 when off: a uniform for a shader to skip the lookup with. */
export const landShadowNow: N = landAmount
/**
 * Share of the sun reaching a point of the flat world (positionWorld; curve.ts bends only what
 * is projected): 1 in sunlight, 1 - strength deep in a land shadow. One texture read.
 */
export function landSunlight(world: N): N {
  return float(1).sub(landAmount.mul(landShadeOf(landMap.sample(world.xz.mul(landInvSize).add(0.5)).level(float(0)), world.y)))
}
/** 0 in sunlight to 1 in shade, from the texture's cell and a height (landSunlightAt, in the shader). */
const landShadeOf = Fn(([cell, height]: [N, N]) => {
  const out = float(0).toVar()
  const e = clamp(cell.a.sub(LAND_EDGE_FROM).mul(LAND_EDGE_INV_SPAN), 0, 1).toVar()
  // Skip height clearance and Hermites on open sunlit cells (~80% of daytime terrain) and
  // skip the clearance/edge Hermites on shaded interior ground pixels where cell.b >= dh and e >= 1.
  If(e.greaterThan(0.001), () => {
    const edge = float(1).toVar()
    If(e.lessThan(1), () => {
      edge.assign(e.mul(e).mul(float(3).sub(e.mul(2))))
    })
    const dh = max(height.sub(cell.g), 0).toVar()
    If(cell.b.greaterThanEqual(dh), () => {
      out.assign(edge)
    }).Else(() => {
      const u = clamp(cell.b.add(landSoft).sub(dh).mul(landInvSoft), 0, 1).toVar()
      out.assign(edge.mul(u.mul(u).mul(float(3).sub(u.mul(2)))))
    })
  })
  return out
})

// The same lookup at the surface being drawn, as one node: the sun's shadow and the sky's light
// both read it, and a shader that uses both reads the texture once. Guarded behind landAmount /
// landSky so night frames and presets without land shadows skip the texture read completely.
const landShadeHere = Fn(() => {
  const shade = float(0).toVar()
  If(landAmount.greaterThan(0.001).or(landSky.greaterThan(0.001)), () => {
    const cell = landMap.sample(positionWorld.xz.mul(landInvSize).add(0.5)).level(float(0))
    shade.assign(landShadeOf(cell, positionWorld.y))
  })
  return shade
})()
/** Share of the sun reaching the surface being drawn, for the sun's shadow node. */
export const landSunlightHere: N = float(1).sub(landAmount.mul(landShadeHere))
/** Share of the sky's light reaching the surface being drawn, for the hemisphere light. */
export const landSkylightHere: N = float(1).sub(landSky.mul(landShadeHere))

/** Ground heights at cell centres over a wrapping tile `size` metres across, centred on the origin. */
export function sampleShadeGround(ground: { size: number; heightAt(x: number, z: number): number }, cells = SHADE_CELLS, out = new Float32Array(cells * cells)): Float32Array {
  const step = ground.size / cells, half = ground.size * 0.5, start = 0.5 * step - half
  for (let j = 0; j < cells; j++) {
    const z = start + j * step, row = j * cells
    for (let i = 0; i < cells; i++) {
      const h = ground.heightAt(start + i * step, z)
      out[row + i] = Number.isFinite(h) ? h : 0
    }
  }
  return out
}

/**
 * The shadow height over every cell for a light in direction `light` (toward it, any length).
 * `invRadius` is 1 / the planet's drawn radius, 0 on a flat world. A light at or below the
 * horizon, or a broken direction, shades nothing: the result is the ground itself.
 * `out` and `travel` (metres from the land that cast each cell's shadow) are reused if given.
 */
export function sweepTerrainShade(
  ground: Float32Array, cells: number, size: number, light: { x: number; y: number; z: number }, invRadius = 0,
  out = new Float32Array(cells * cells), travel = new Float32Array(cells * cells),
): Float32Array {
  out.set(ground)
  travel.fill(0)
  const flat = Math.sqrt(light.x * light.x + light.z * light.z)
  if (!(light.y > 1e-4) || !(flat > 1e-5) || !Number.isFinite(flat + light.y)) return out
  const invFlat = 1 / flat
  const pitch = light.y * invFlat
  const ux = light.x * invFlat, uz = light.z * invFlat
  // Sweep along the axis the light leans most along, so the cell toward the sun is one column
  // (or row) on and at most one cell aside.
  const alongX = Math.abs(ux) >= Math.abs(uz)
  const lead = alongX ? ux : uz, side = (alongX ? uz : ux) / Math.abs(lead)
  const toward = lead > 0 ? 1 : -1
  const length = (size / cells) * Math.sqrt(1 + side * side)
  const curve = Number.isFinite(invRadius) && invRadius > 0 ? invRadius / 2 : 0
  // Hoist constant step floor/fraction and incremental curve drop out of the 2 * cells^2 inner loop.
  const sideFloor = Math.floor(side)
  const f = side - sideFloor
  const dropBase = length * pitch + length * length * curve
  const curve2L = 2 * length * curve
  const isPow2 = (cells & (cells - 1)) === 0
  const mask = cells - 1
  const shift = isPow2 ? (Math.clz32(cells) ^ 31) : 0
  const totalPasses = cells * 2
  // Start anywhere and go round twice: the first lap seeds each cell, the second brings in
  // shadows that crossed the tile's edge. The curve's climb keeps a shadow short of a lap.
  // Specialize power-of-two grids (SHADE_CELLS = 256) outside the inner loops to drop 4 branches/cell.
  let a = toward > 0 ? cells - 1 : 0
  if (alongX) {
    if (isPow2 && cells > 1) {
      a = (a - toward) & mask
      for (let n = 1; n < totalPasses; n++) {
        const from = (a + toward) & mask
        const iStart = ((sideFloor & mask) << shift) + from
        let t0 = travel[iStart], o0 = out[iStart]
        for (let b = 0; b < cells; b++) {
          const i1 = (((b + sideFloor + 1) & mask) << shift) + from
          const t1 = travel[i1], o1 = out[i1]
          const walked = t0 + (t1 - t0) * f
          const shade = o0 + (o1 - o0) * f - dropBase - walked * curve2L
          const i = (b << shift) + a
          const g = ground[i]
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
          t0 = t1; o0 = o1
        }
        a = (a - toward) & mask
      }
    } else {
      a = ((a - toward) % cells + cells) % cells
      for (let n = 1; n < totalPasses; n++) {
        const from = ((a + toward) % cells + cells) % cells
        for (let b = 0; b < cells; b++) {
          const b0Raw = b + sideFloor
          const b0 = ((b0Raw % cells) + cells) % cells
          const b1 = (((b0Raw + 1) % cells) + cells) % cells
          const i0 = b0 * cells + from
          const i1 = b1 * cells + from
          const t0 = travel[i0], o0 = out[i0]
          const walked = t0 + (travel[i1] - t0) * f
          const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
          const i = b * cells + a
          const g = ground[i]
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
        }
        a = ((a - toward) % cells + cells) % cells
      }
    }
  } else if (isPow2 && cells > 1) {
    a = (a - toward) & mask
    for (let n = 1; n < totalPasses; n++) {
      const fromRow = ((a + toward) & mask) << shift
      const aRow = a << shift
      const iStart = fromRow + (sideFloor & mask)
      let t0 = travel[iStart], o0 = out[iStart]
      for (let b = 0; b < cells; b++) {
        const i1 = fromRow + ((b + sideFloor + 1) & mask)
        const t1 = travel[i1], o1 = out[i1]
        const walked = t0 + (t1 - t0) * f
        const shade = o0 + (o1 - o0) * f - dropBase - walked * curve2L
        const i = aRow + b
        const g = ground[i]
        if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
        t0 = t1; o0 = o1
      }
      a = (a - toward) & mask
    }
  } else {
    a = ((a - toward) % cells + cells) % cells
    for (let n = 1; n < totalPasses; n++) {
      const from = ((a + toward) % cells + cells) % cells
      const fromRow = from * cells
      const aRow = a * cells
      for (let b = 0; b < cells; b++) {
        const b0Raw = b + sideFloor
        const b0 = ((b0Raw % cells) + cells) % cells
        const b1 = (((b0Raw + 1) % cells) + cells) % cells
        const i0 = fromRow + b0
        const i1 = fromRow + b1
        const t0 = travel[i0], o0 = out[i0]
        const walked = t0 + (travel[i1] - t0) * f
        const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
        const i = aRow + b
        const g = ground[i]
        if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
      }
      a = ((a - toward) % cells + cells) % cells
    }
  }
  return out
}

/** A cell is in shadow when the shadow stands this far clear of its ground, metres. */
export const LAND_SHADED_OVER = 0.5
/**
 * For surfaces, over every cell and smoothed with a 1-2-1 pass each way, twice, round the
 * wrapping tile: how far the shadow stands clear of the ground (shade - ground, never
 * negative), or with `share` the share of cells in shadow, 0 to 1. The cells are metres across:
 * unsmoothed, the edge of a shadow follows them in steps.
 */
let blurRowDirtyA = new Uint8Array(SHADE_CELLS)
let blurRowDirtyB = new Uint8Array(SHADE_CELLS)
const HALF_ONE = 0x3c00

export function blurShade(shade: Float32Array, ground: Float32Array, cells: number, share = false, out = new Float32Array(cells * cells), scratch = new Float32Array(cells * cells)): Float32Array {
  if (blurRowDirtyA.length < cells) {
    blurRowDirtyA = new Uint8Array(cells)
    blurRowDirtyB = new Uint8Array(cells)
  }
  let dirty = blurRowDirtyA
  let nextDirty = blurRowDirtyB
  let anyRow = 0
  for (let j = 0; j < cells; j++) {
    const row = j * cells
    let rowHas = 0
    if (share) {
      for (let i = 0; i < cells; i++) {
        const idx = row + i
        const v = shade[idx] - ground[idx] > LAND_SHADED_OVER ? 1 : 0
        out[idx] = v
        if (v !== 0) rowHas = 1
      }
    } else {
      for (let i = 0; i < cells; i++) {
        const idx = row + i
        const clear = shade[idx] - ground[idx]
        const v = clear > 0 ? clear : 0
        out[idx] = v
        if (v !== 0) rowHas = 1
      }
    }
    dirty[j] = rowHas
    anyRow |= rowHas
  }
  if (!anyRow) return out
  const last = cells - 1
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < cells; j++) {
      const row = j * cells
      if (!dirty[j]) {
        scratch.fill(0, row, row + cells)
      } else if (last === 0) {
        scratch[row] = out[row]
      } else {
        scratch[row] = (out[row + last] + 2 * out[row] + out[row + 1]) * 0.25
        for (let i = 1; i < last; i++) {
          const idx = row + i
          scratch[idx] = (out[idx - 1] + 2 * out[idx] + out[idx + 1]) * 0.25
        }
        scratch[row + last] = (out[row + last - 1] + 2 * out[row + last] + out[row]) * 0.25
      }
    }
    for (let j = 0; j < cells; j++) {
      const jUp = j === 0 ? last : j - 1
      const jDn = j === last ? 0 : j + 1
      const rowMid = j * cells
      if (!(dirty[jUp] | dirty[j] | dirty[jDn])) {
        out.fill(0, rowMid, rowMid + cells)
        nextDirty[j] = 0
        continue
      }
      nextDirty[j] = 1
      const rowUp = jUp * cells
      const rowDn = jDn * cells
      for (let i = 0; i < cells; i++) {
        out[rowMid + i] = (scratch[rowUp + i] + 2 * scratch[rowMid + i] + scratch[rowDn + i]) * 0.25
      }
    }
    const tmp = dirty; dirty = nextDirty; nextDirty = tmp
  }
  return out
}

export interface TerrainShade {
  /** The shadow height texture and 1 / the world's size, for a shader: uv = xz * invSize + 0.5. */
  readonly map: N
  readonly invSize: N
  /** Bring the shade up to date for this light. Cheap when nothing has moved. */
  refresh(light: THREE.Vector3Like): void
  /**
   * Once a frame: set how strongly the land shadow falls on surfaces under this light, and
   * keep the shade current while it does. With the switch off nothing is swept.
   */
  cast(light: THREE.Vector3Like): void
  /** Sweeps so far, for checks. */
  readonly sweeps: number
  dispose(): void
}

export function createTerrainShade(terrain: Pick<Terrain, 'size' | 'heightAt' | 'onRegenerate'>): TerrainShade {
  const cells = SHADE_CELLS
  // Red: the shadow's top, for the air. The rest for surfaces (landSunlight). Green: the ground
  // it was swept over. Blue: how far the shadow stands clear of it. Alpha: the share of cells
  // round about in shadow. Both smoothed.
  const tex = new THREE.DataTexture(new Uint16Array(cells * cells * 4), cells, cells, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.name = 'Terrain shade height'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  const invSize = uniform(1 / 2048) as N
  const ground = new Float32Array(cells * cells), shade = new Float32Array(cells * cells), travel = new Float32Array(cells * cells)
  const clear = new Float32Array(cells * cells), covered = new Float32Array(cells * cells), scratch = new Float32Array(cells * cells)
  const groundHalf = new Uint16Array(cells * cells)
  const swept = new THREE.Vector3()
  let sweptCurve = -1
  let groundStale = true, sweptAt = -Infinity, sweeps = 0
  const unsubscribe = terrain.onRegenerate?.(() => { groundStale = true }) ?? (() => {})
  const dir = new THREE.Vector3()
  landMap.value = tex

  return {
    map: texture(tex) as N,
    invSize,
    get sweeps() { return sweeps },
    refresh(light) {
      if (!(terrain.size > 0)) return
      dir.set(light.x, light.y, light.z)
      if (!(dir.lengthSq() > 1e-12)) return
      dir.normalize()
      const curve = curveFactor()
      const moved = groundStale || curve !== sweptCurve || dir.dot(swept) < RESWEEP_COS
      if (!moved) return
      const now = performance.now()
      // A new world or a changed planet is swept at once; the day's slow turn is rate limited.
      if (!groundStale && curve === sweptCurve && now - sweptAt < RESWEEP_MS) return
      const rebuiltGround = groundStale
      if (groundStale) { sampleShadeGround(terrain, cells, ground); invSize.value = 1 / terrain.size; groundStale = false }
      sweepTerrainShade(ground, cells, terrain.size, dir, curve, shade, travel)
      const data = tex.image.data as Uint16Array
      const toHalfFloat = THREE.DataUtils.toHalfFloat
      blurShade(shade, ground, cells, false, clear, scratch)
      blurShade(shade, ground, cells, true, covered, scratch)
      if (rebuiltGround) {
        for (let i = 0, o = 0; i < shade.length; i++, o += 4) {
          const g = ground[i], s = shade[i], c = clear[i], cov = covered[i]
          const gh = g === 0 ? 0 : toHalfFloat(g)
          groundHalf[i] = gh
          data[o] = s === g ? gh : toHalfFloat(s)
          data[o + 1] = gh
          data[o + 2] = c === 0 ? 0 : toHalfFloat(c)
          data[o + 3] = cov === 0 ? 0 : (cov === 1 ? HALF_ONE : toHalfFloat(cov))
        }
      } else {
        for (let i = 0, o = 0; i < shade.length; i++, o += 4) {
          const s = shade[i], c = clear[i], cov = covered[i]
          data[o] = s === ground[i] ? groundHalf[i] : toHalfFloat(s)
          data[o + 2] = c === 0 ? 0 : toHalfFloat(c)
          data[o + 3] = cov === 0 ? 0 : (cov === 1 ? HALF_ONE : toHalfFloat(cov))
        }
      }
      tex.needsUpdate = true
      swept.copy(dir); sweptCurve = curve; sweptAt = now; sweeps++
      longFrames.end('weather.terrainShade', now)
    },
    cast(light) {
      const len = Math.sqrt(light.x * light.x + light.y * light.y + light.z * light.z)
      const y = light.y / (len || 1)
      published.amount = terrain.size > 0 ? landShadowAmount(landShadow.value, landShadowStrength.value, y, shaftLook().land) : 0
      // The sky's share follows the sun's: it goes as the shadow does, and is never more than it.
      published.sky = published.amount * Math.min(1, Math.max(0, landShadowSky.value) / Math.max(0.05, landShadowStrength.value))
      if (!(published.amount > 0)) return
      published.soft = landShadowSoftHeight(landShadowSoftness.value, y)
      published.invSize = 1 / terrain.size
      this.refresh(light)
    },
    dispose() {
      unsubscribe()
      if (landMap.value === tex) { landMap.value = blank; published.amount = 0; published.sky = 0 }
      tex.dispose()
    },
  }
}
