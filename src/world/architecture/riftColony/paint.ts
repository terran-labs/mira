import { buildMergedSolidBuffer, OPAQUE_ARCH_ROLES, type BuiltSpaceBase } from '../meshBuilder'
import type { Point } from './roads'

export type ColonyGeometry = BuiltSpaceBase & { spillQuads: number }
export type Spill = [Point, Point, Point, Point]

/**
 * The railhead uses self-lit metal and foliage. The town uses those colours
 * on entire buildings and trees, so give them the unlit shell and earth
 * finishes, reserving the faint metal emission for light falling on surfaces.
 * Keep the existing packed vertex format, material and holiday lamp mask.
 */
export function buildColonySolidBuffer(built: ColonyGeometry) {
  const geometry = buildMergedSolidBuffer(built)
  const paint = geometry.getAttribute('aPaint')
  const ranges = new Map<string, number>()
  let count = 0
  for (const role of OPAQUE_ARCH_ROLES) {
    ranges.set(role,count)
    count += built.meshes[role].positions.length/3
  }
  const shell = paint.getW(ranges.get('shell')!)
  const earth = paint.getW(ranges.get('soil')!)
  const start = ranges.get('accent')!
  const lamp = paint.getW(start)
  const end = start+built.meshes.accent.positions.length/3
  const spill = end-6*built.spillQuads
  for (let i=start; i<spill; i++) paint.setW(i,shell)
  const leaves = ranges.get('foliage')!
  for (let i=leaves; i<leaves+built.meshes.foliage.positions.length/3; i++) paint.setW(i,earth)

  // Each spill is a quad ordered from the lit edge outwards. MeshCollector
  // emits ABC, ACD. The shader interpolates surface and colour across it.
  for (let i=spill; i<end; i++) {
    const corner = (i-spill)%6
    if (corner===0 || corner===1 || corner===3) paint.setXYZW(i,0.93,0.71,0.47,lamp)
    else paint.setXYZW(i,0.81,0.78,0.74,shell)
  }
  return geometry
}
