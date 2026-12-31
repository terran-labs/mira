import type { BufferGeometry } from 'three/webgpu'
import { buildMergedSolidBuffer, OPAQUE_ARCH_ROLES, type BuiltSpaceBase } from '../meshBuilder'
import type { Point } from './roads'

export type ColonyGeometry = BuiltSpaceBase & { spillQuads: number; garden?: BufferGeometry }
export type Spill = [Point, Point, Point, Point]

/**
 * The railhead uses self-lit metal and foliage. The town uses those colours
 * on entire buildings and trees, so give them the unlit shell and earth
 * finishes, reserving the faint metal emission for light falling on surfaces.
 * Keep the existing packed vertex format, material and holiday lamp mask.
 */
export function buildColonySolidBuffer(built: ColonyGeometry) {
  return paintColony(built,buildMergedSolidBuffer(built))
}

export function paintColony(built: ColonyGeometry, geometry: BufferGeometry) {
  const paint = geometry.getAttribute('aPaint')
  const ranges = new Map<string, number>()
  let count = 0
  for (const role of OPAQUE_ARCH_ROLES) {
    ranges.set(role,count)
    count += built.meshes[role].positions.length/3
  }
  const packed = paint.array
  const metal = packed[4*ranges.get('trim')!+3]
  const soil = ranges.get(built.meshes.soil.positions.length ? 'soil' : 'shell')!
  const earth = paint.getW(soil)
  const start = ranges.get('accent')!
  const lamp = paint.getW(start)
  const end = start+built.meshes.accent.positions.length/3
  const spill = end-6*built.spillQuads
  // The base shell has broad mottling. Use the plain matte finish on
  // pressure panels and the subtler trim patina on exposed steel.
  const panels = ranges.get('shell')!
  for (let i=panels; i<panels+built.meshes.shell.positions.length/3; i++) packed[4*i+3] = packed[4*soil+3]
  for (let i=start; i<spill; i++) packed[4*i+3] = metal
  const leaves = ranges.get('foliage')!
  // Low garden lamps catch the undersides of the leaves, leaving the
  // tops lit by the sky. The metal part has a fraction of the leaf glow.
  const normal = geometry.getAttribute('normal')
  for (let i=leaves; i<leaves+built.meshes.foliage.positions.length/3; i++) {
    const dy = normal.getY(i)
    const tone = 0.8+0.17*dy
    paint.setXYZW(i,0.35*tone,0.68*tone,0.33*tone,dy < -0.16 ? lamp : earth)
  }

  // Each spill is a quad ordered from the lit edge outwards. MeshCollector
  // emits ABC, ACD. The shader interpolates surface and colour across it.
  for (let i=spill; i<end; i++) {
    const corner = (i-spill)%6
    if (corner===0 || corner===1 || corner===3) paint.setXYZW(i,0.93,0.71,0.47,lamp)
    else paint.setXYZW(i,0.81,0.78,0.74,earth)
  }
  return geometry
}
