import type { ClipmapField } from './clipmapField'
import { MORPH_START } from './clipmapGrid'
import { MICRO_FADE_START } from './clipmapMicro'
import { smoothstep } from './noise'

/** One record per fixed ground effect. Only the transition strip depends on
 * the eye's location, and the strip can move while the eye stands still. */
export interface GroundPatch {
  spacing: number
  relief: number
  morph: number
  eyeX?: number
  eyeZ?: number
  start?: number
  end?: number
  finest?: number
  limit?: number
  sea?: number
}

/** Return true when the patch needs fresh heights from the drawn surface. */
export function updateGroundPatch(field: ClipmapField | undefined, cell: number,
  x: number, z: number, radius: number, out: GroundPatch): boolean {
  const finest = field?.finest.value ?? cell, relief = field?.microGain.value ?? 0
  const sea = field?.sea.value, limit = field?.maxMorphStep.value ?? 0
  const ex = (field?.eye.value.x ?? 0) - x, ez = (field?.eye.value.y ?? 0) - z
  const d = Math.max(Math.abs(ex), Math.abs(ez))
  const band = field?.morphBand.value
  let spacing = finest, morph = 0
  while (band && spacing > 0 && spacing <= limit) {
    // Small relief fades before the vertices slide onto the coarser grid.
    const fade = spacing === finest && relief > 0 ? MORPH_START - MICRO_FADE_START : 0
    const near = (d - radius) / spacing, far = (d + radius) / spacing
    if (far < band.x - fade - 2) break
    if (near <= band.y + 3) {
      spacing = 0
      morph = smoothstep(band.x - 2, band.x - 1, far) * smoothstep(band.y + 3, band.y + 2, near)
      break
    }
    spacing *= 2
  }
  if (spacing === out.spacing && relief === out.relief && finest === out.finest && sea === out.sea &&
      (spacing > 0 || (ex === out.eyeX && ez === out.eyeZ && limit === out.limit &&
        band?.x === out.start && band?.y === out.end))) return false
  out.eyeX = ex
  out.eyeZ = ez
  out.start = band?.x
  out.end = band?.y
  out.finest = finest
  out.limit = limit
  out.sea = sea
  out.spacing = spacing
  out.relief = relief
  out.morph = morph
  return true
}
