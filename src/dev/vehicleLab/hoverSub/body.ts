/**
 * The shipped hovercraft (Lowwing) taken apart into named parts, for the hover to submarine
 * study (issue #295).
 *
 * Vehicle lab only. Nothing here is imported by the game and src/vehicles/hover is read, never
 * edited: this runs the shipped generator (buildDuctHover) at the detail the game's close model
 * settles on and sorts the pieces it makes by the order it makes them in. So the study's body is
 * the shipped body, piece for piece, and a change to the shipped design moves the study with it,
 * or stops it with a clear error when the pieces no longer come in the order the schemes expect.
 */
import type * as THREE from 'three/webgpu'
import { HoverBody } from '../../../vehicles/hover/HoverBody'
import { buildDuctHover, LOWWING, LOWWING_SPEC } from '../../../vehicles/hover/lowwing'
import type { Builder, Mat, Piece } from '../../../vehicles/jetgen/shapes'

/** The shipped craft's parts, in the order lowwing.ts builds them, with the materials each is made of. */
const ORDER = [
  ['intakeR', 'paint paint chrome dark'], ['intakeL', 'paint paint chrome dark'],
  ['canopy', 'glass'], ['tub', 'trim trim trim'], ['coaming', 'paint paint'],
  ['headSurround', 'dark'], ['tailSurround', 'dark'],
  ['cowl', 'paint dark'], ['cowlGlow', 'glow'], ['plug', 'dark'], ['plugGlow', 'glow'],
  ['pedestal', 'paint'], ['wingR', 'paint accent'], ['wingL', 'paint accent'], ['wingStripe', 'accent accent'],
  ['blisterFR', 'paint'], ['blisterFL', 'paint'], ['portFR', 'chrome dark'], ['portGlowFR', 'glow'], ['portFL', 'chrome dark'], ['portGlowFL', 'glow'],
  ['blisterAR', 'paint'], ['blisterAL', 'paint'], ['portAR', 'chrome dark'], ['portGlowAR', 'glow'], ['portAL', 'chrome dark'], ['portGlowAL', 'glow'],
  ['noseStripe', 'accent'], ['chine', 'accent'], ['skirt', 'dark'], ['hull', 'paint'],
] as const

export type ShippedPart = typeof ORDER[number][0]

export interface ShippedHover {
  /** The generator detail the game's close model uses. */
  detail: number
  parts: Record<ShippedPart, Piece[]>
  head: THREE.BufferGeometry[]
  tail: THREE.BufferGeometry[]
  /** The shipped craft's own builder, for reading the hull's section and skin. */
  builder: Builder
  /** True when the point is inside the hull's skin: the shipped generator's own attachment test. */
  inside(x: number, y: number, z: number): boolean
  /** The four lift ports: centre of each port's mouth. Fore right, fore left, aft right, aft left. */
  ports: [number, number, number][]
  /** The rear duct's exit: centre and half size. */
  nozzle: { y: number; z: number; halfWidth: number; halfHeight: number }
  /** Headlamp centres. */
  beams: [number, number, number][]
  /** The cockpit opening, as lowwing.ts gives it to the shape kit. */
  canopy: { z0: number; z1: number; width: number; bulge: number }
}

/**
 * Builds the shipped craft and names its pieces. Throws when the shipped generator no longer
 * makes the pieces this study moves.
 */
export function readShippedHover(): ShippedHover {
  // The close model steps its detail down until it fits its triangle budget; ask it what it chose.
  const probe = new HoverBody(LOWWING_SPEC, 0), detail = probe.detail
  probe.dispose()
  const built = buildDuctHover(LOWWING, detail), b = built.builder, pieces = b.pieces
  const stop = (what: string): never => { throw new Error(`Hover sub study: the shipped hovercraft changed (${what}). Update src/dev/vehicleLab/hoverSub/body.ts.`) }
  const parts = {} as Record<ShippedPart, Piece[]>
  let i = 0
  for (const [name, mats] of ORDER) {
    const want = mats.split(' ') as Mat[], got = pieces.slice(i, i + want.length)
    if (got.length !== want.length || got.some((p, k) => p.mat !== want[k])) stop(`${name} is ${got.map(p => p.mat).join(' ') || 'missing'}, expected ${mats}`)
    parts[name] = got
    i += want.length
  }
  if (i !== pieces.length) stop(`${pieces.length - i} pieces more than expected`)
  if (b.hover.length !== 4 || !b.gimbal) stop('lift ports or rear duct')
  // The ports are recorded 12 cm under their mouths, for the pad fields; the mouth is what moves.
  const mouth = (name: ShippedPart): [number, number, number] => {
    const g = parts[name][0].geometry; g.computeBoundingBox()
    const box = g.boundingBox!
    return [(box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2]
  }
  return {
    detail, parts, head: built.head, tail: built.tail, builder: b, inside: built.inside,
    ports: [mouth('portFR'), mouth('portFL'), mouth('portAR'), mouth('portAL')],
    nozzle: b.gimbal!, beams: built.beams, canopy: LOWWING.canopy,
  }
}
