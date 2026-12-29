import type { MeshStandardNodeMaterial, Node } from 'three/webgpu'
import { smoothstep, positionLocal } from 'three/tsl'
import { buildMergedSolidBuffer, OPAQUE_ARCH_ROLES, type BuiltSpaceBase } from '../meshBuilder'
import type { Point } from './roads'

export type ColonyGeometry = BuiltSpaceBase & { spillQuads: number; addedHomes: number }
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
  const metal = paint.getW(ranges.get('trim')!)
  const earth = paint.getW(ranges.get('soil')!)
  const start = ranges.get('accent')!
  const lamp = paint.getW(start)
  const end = start+built.meshes.accent.positions.length/3
  const spill = end-6*built.spillQuads
  // The base shell has broad mottling. Use the plain matte finish on
  // pressure panels and the subtler trim patina on exposed steel.
  const panels = ranges.get('shell')!
  for (let i=panels; i<panels+built.meshes.shell.positions.length/3; i++) paint.setW(i,earth)
  for (let i=start; i<spill; i++) paint.setW(i,metal)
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

/** Share this one derivative of the railhead glass across all three tiers.
 * Retain its sky reflection and night controls. The spring line of the
 * main canopy catches more window light than the panes above it. */
export function colonyGlass(source: MeshStandardNodeMaterial) {
  const glass = source.clone()
  glass.name = 'rift-colony-glass'
  glass.forceSinglePass = true
  const rim = smoothstep(0.0,12.0,positionLocal.y.sub(24).abs()).oneMinus()
  if (source.emissiveNode) glass.emissiveNode = (source.emissiveNode as Node<'vec3'>).mul(rim.mul(0.14).add(0.29))
  if (source.opacityNode) glass.opacityNode = (source.opacityNode as Node<'float'>).mul(0.78)
  return glass
}
