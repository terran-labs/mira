import type { BufferGeometry } from 'three/webgpu'
import { SPACE_BASE_PARTS } from '../../src/world/architecture/meshBuilder'

/** What the shader reads back from a base's packed vertices (spaceBaseFinish.ts spaceBasePaint): linear colour, surface and finish. */
export function paintOf(solid: BufferGeometry): (vertex: number) => { r: number; g: number; b: number; surface: readonly number[]; finish: number } {
  const paint = solid.getAttribute('aPaint')
  return i => ({ r: paint.getX(i) ** 2, g: paint.getY(i) ** 2, b: paint.getZ(i) ** 2, ...SPACE_BASE_PARTS[Math.round(paint.getW(i) * 255)] })
}
