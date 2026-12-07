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
 */
import { longFrames } from '../../core/longFrames'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import type { Terrain } from '../Terrain'
import { curveFactor } from '../curve'

type N = any // TSL node

export const SHADE_CELLS = 256
/** The light must move this far (cosine of a third of a degree) before the shade is swept again. */
const RESWEEP_COS = Math.cos((0.33 * Math.PI) / 180)
/** Least time between sweeps, so a fast day clock cannot sweep every frame. */
const RESWEEP_MS = 200

/** Ground heights at cell centres over a wrapping tile `size` metres across, centred on the origin. */
export function sampleShadeGround(ground: { size: number; heightAt(x: number, z: number): number }, cells = SHADE_CELLS, out = new Float32Array(cells * cells)): Float32Array {
  const step = ground.size / cells, half = ground.size / 2
  for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const h = ground.heightAt((i + 0.5) * step - half, (j + 0.5) * step - half)
    out[j * cells + i] = Number.isFinite(h) ? h : 0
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
  const flat = Math.hypot(light.x, light.z)
  if (!(light.y > 1e-4) || !(flat > 1e-5) || !Number.isFinite(flat + light.y)) return out
  const pitch = light.y / flat
  const ux = light.x / flat, uz = light.z / flat
  // Sweep along the axis the light leans most along, so the cell toward the sun is one column
  // (or row) on and at most one cell aside.
  const alongX = Math.abs(ux) >= Math.abs(uz)
  const lead = alongX ? ux : uz, side = (alongX ? uz : ux) / Math.abs(lead)
  const toward = lead > 0 ? 1 : -1
  const length = (size / cells) * Math.hypot(1, side)
  const curve = Number.isFinite(invRadius) && invRadius > 0 ? invRadius / 2 : 0
  // Hoist constant step floor/fraction and incremental curve drop out of the 2 * cells^2 inner loop.
  const sideFloor = Math.floor(side)
  const f = side - sideFloor
  const dropBase = length * pitch + length * length * curve
  const curve2L = 2 * length * curve
  const isPow2 = (cells & (cells - 1)) === 0
  const mask = cells - 1
  const totalPasses = cells * 2
  // Start anywhere and go round twice: the first lap seeds each cell, the second brings in
  // shadows that crossed the tile's edge. The curve's climb keeps a shadow short of a lap.
  // Specialize power-of-two grids (SHADE_CELLS = 256) outside the inner loops to drop 4 branches/cell.
  let a = toward > 0 ? cells - 1 : 0
  if (alongX) {
    if (isPow2) {
      for (let n = 0; n < totalPasses; n++) {
        if (n > 0) {
          const from = (a + toward) & mask
          for (let b = 0; b < cells; b++) {
            const b0Raw = b + sideFloor
            const i0 = (b0Raw & mask) * cells + from
            const i1 = ((b0Raw + 1) & mask) * cells + from
            const walked = travel[i0] + (travel[i1] - travel[i0]) * f
            const shade = out[i0] + (out[i1] - out[i0]) * f - dropBase - walked * curve2L
            const i = b * cells + a
            if (shade > ground[i]) { out[i] = shade; travel[i] = walked + length } else { out[i] = ground[i]; travel[i] = 0 }
          }
        }
        a = (a - toward) & mask
      }
    } else {
      for (let n = 0; n < totalPasses; n++) {
        if (n > 0) {
          const from = ((a + toward) % cells + cells) % cells
          for (let b = 0; b < cells; b++) {
            const b0Raw = b + sideFloor
            const b0 = ((b0Raw % cells) + cells) % cells
            const b1 = (((b0Raw + 1) % cells) + cells) % cells
            const i0 = b0 * cells + from
            const i1 = b1 * cells + from
            const walked = travel[i0] + (travel[i1] - travel[i0]) * f
            const shade = out[i0] + (out[i1] - out[i0]) * f - dropBase - walked * curve2L
            const i = b * cells + a
            if (shade > ground[i]) { out[i] = shade; travel[i] = walked + length } else { out[i] = ground[i]; travel[i] = 0 }
          }
        }
        a = ((a - toward) % cells + cells) % cells
      }
    }
  } else if (isPow2) {
    for (let n = 0; n < totalPasses; n++) {
      if (n > 0) {
        const fromRow = ((a + toward) & mask) * cells
        const aRow = a * cells
        for (let b = 0; b < cells; b++) {
          const b0Raw = b + sideFloor
          const i0 = fromRow + (b0Raw & mask)
          const i1 = fromRow + ((b0Raw + 1) & mask)
          const walked = travel[i0] + (travel[i1] - travel[i0]) * f
          const shade = out[i0] + (out[i1] - out[i0]) * f - dropBase - walked * curve2L
          const i = aRow + b
          if (shade > ground[i]) { out[i] = shade; travel[i] = walked + length } else { out[i] = ground[i]; travel[i] = 0 }
        }
      }
      a = (a - toward) & mask
    }
  } else {
    for (let n = 0; n < totalPasses; n++) {
      if (n > 0) {
        const from = ((a + toward) % cells + cells) % cells
        const fromRow = from * cells
        const aRow = a * cells
        for (let b = 0; b < cells; b++) {
          const b0Raw = b + sideFloor
          const b0 = ((b0Raw % cells) + cells) % cells
          const b1 = (((b0Raw + 1) % cells) + cells) % cells
          const i0 = fromRow + b0
          const i1 = fromRow + b1
          const walked = travel[i0] + (travel[i1] - travel[i0]) * f
          const shade = out[i0] + (out[i1] - out[i0]) * f - dropBase - walked * curve2L
          const i = aRow + b
          if (shade > ground[i]) { out[i] = shade; travel[i] = walked + length } else { out[i] = ground[i]; travel[i] = 0 }
        }
      }
      a = ((a - toward) % cells + cells) % cells
    }
  }
  return out
}

export interface TerrainShade {
  /** The shadow height texture and 1 / the world's size, for a shader: uv = xz * invSize + 0.5. */
  readonly map: N
  readonly invSize: N
  /** Bring the shade up to date for this light. Cheap when nothing has moved. */
  refresh(light: THREE.Vector3Like): void
  /** Sweeps so far, for checks. */
  readonly sweeps: number
  dispose(): void
}

export function createTerrainShade(terrain: Pick<Terrain, 'size' | 'heightAt' | 'onRegenerate'>): TerrainShade {
  const cells = SHADE_CELLS
  const tex = new THREE.DataTexture(new Uint16Array(cells * cells), cells, cells, THREE.RedFormat, THREE.HalfFloatType)
  tex.name = 'Terrain shade height'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  const invSize = uniform(1 / 2048) as N
  const ground = new Float32Array(cells * cells), shade = new Float32Array(cells * cells), travel = new Float32Array(cells * cells)
  const swept = new THREE.Vector3()
  let sweptCurve = -1
  let groundStale = true, sweptAt = -Infinity, sweeps = 0
  const unsubscribe = terrain.onRegenerate?.(() => { groundStale = true }) ?? (() => {})
  const dir = new THREE.Vector3()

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
      if (groundStale) { sampleShadeGround(terrain, cells, ground); invSize.value = 1 / terrain.size; groundStale = false }
      sweepTerrainShade(ground, cells, terrain.size, dir, curve, shade, travel)
      const data = tex.image.data as Uint16Array
      for (let i = 0; i < shade.length; i++) data[i] = THREE.DataUtils.toHalfFloat(shade[i])
      tex.needsUpdate = true
      swept.copy(dir); sweptCurve = curve; sweptAt = now; sweeps++
      longFrames.end('weather.terrainShade', now)
    },
    dispose() { unsubscribe(); tex.dispose() },
  }
}
