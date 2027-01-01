import * as T from 'three/webgpu'
import { mergeStatic } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import { loft, type Section } from './sculptGeometry'

// Tool space. X is up, -Y is the line of pull and +Z faces the right palm.
export const PALM = new T.Vector3(0, -.044, -.040)
export const BRACE = new T.Vector3(0, -.145, -.090)
export const MUZZLE = .246
export const RAKE = -Math.PI / 4

function socket(parent: T.Group, name: string, point?: T.Vector3) {
  const group = new T.Group()
  group.name = name
  if (point) group.position.copy(point)
  parent.add(group)
  return group
}

/** The open tail lets the cuff pass between the spars. Both ends of the grip
 * carry load into the shroud, with the beam passing through its midpoint. */
export function axialGrapple(wrist: T.Group, pelvis: T.Group) {
  const palm = socket(wrist, 'rey-grip', PALM)
  const dock = socket(pelvis, 'rey-grapple-dock', new T.Vector3(.26, .04, .09))
  dock.rotation.y = Math.PI / 2
  const barrel = socket(palm, 'rey-grapple')
  const shell = setRole(new T.MeshStandardMaterial({ color: 0xf2e5cf, roughness: .34, metalness: .14 }), 'trim')
  const frame = setRole(new T.MeshStandardMaterial({ color: 0x233244, roughness: .46, metalness: .56 }), 'frame')
  const core = setRole(new T.MeshStandardMaterial({ color: 0x49e6ff, emissive: 0x49e6ff, emissiveIntensity: 1.8 }), 'glow')
  const add = (g: T.BufferGeometry, m: T.Material) => barrel.add(new T.Mesh(g, m))
  const band = (m: T.Material, ...profile: [number, number][]) =>
    add(loft(profile.map(([y, r]) => [y, r, r]), 16), m)

  // Recessed lens, stepped ceramic lip, narrow luminous seals and a dark waist.
  band(core, [-MUZZLE, 0], [-MUZZLE, .024])
  band(frame, [-MUZZLE, .024], [-.254, .030], [-.254, .042], [-.251, .045])
  band(core, [-.251, .045], [-.244, .047])
  band(shell, [-.244, .047], [-.237, .055], [-.211, .055], [-.205, .044])
  band(frame, [-.205, .044], [-.196, .041], [-.133, .041], [-.128, .045])
  band(core, [-.128, .045], [-.118, .045])
  band(shell, [-.118, .045], [-.110, .055], [-.094, .055], [-.087, .043])
  band(frame, [-.087, .043], [-.084, .039], [-.084, 0])

  const grip: Section[] = [[-.102, 0, 0], [-.096, .022, .021], [-.055, .017, .016],
    [0, .016, .015], [.055, .017, .016], [.096, .022, .021], [.102, 0, 0]]
  add(loft(grip, 10, undefined, .82).rotateZ(RAKE - Math.PI / 2), frame)
  for (const s of [-1, 1]) {
    // Taper each spar into the emitter. Stagger the two hinge caps to
    // follow the rake of the handle and leave the back open for the wrist.
    const end = -s * .068
    const rail = (m: T.Material, sections: Section[]) => add(loft(sections, 8, undefined, .48), m)
    rail(frame, [[-.219, 0, 0, 0, s * .046], [-.207, .009, .016, 0, s * .046],
      [-.113, .014, .024, 0, s * .056], [-.091, .015, .024, 0, s * .068],
      [end + .018, .014, .024, 0, s * .070], [end + .024, 0, 0, 0, s * .070]])
    rail(shell, [[-.202, 0, 0, 0, s * .050], [-.182, .007, .015, 0, s * .052],
      [-.115, .008, .022, 0, s * .066], [-.089, .009, .023, 0, s * .079],
      [end + .009, .008, .021, 0, s * .080], [end + .018, 0, 0, 0, s * .077]])
    add(loft([[-.027, 0, 0], [-.027, .012, .012], [.027, .012, .012], [.027, 0, 0]], 10)
      .rotateX(Math.PI / 2).translate(s * .07, end, 0), core)

    // Standoffs leave a finger-width channel between the barrel and the rail.
    add(loft([[-.102, 0, 0], [-.096, .014, .021], [-.082, .014, .022],
      [-.023, .018, .041], [-.010, 0, 0]], 8, undefined, .52)
      .rotateX(Math.PI / 2).translate(s * .054, BRACE.y, 0), shell)
  }
  const ribs: Section[] = [[-.060, 0, 0], [-.056, .017, .017]]
  for (let i = -2; i <= 2; i++) {
    const x = i * .016
    ribs.push([x - .006, .015, .015], [x, .017, .017], [x + .004, .017, .017])
  }
  ribs.push([.056, .017, .017], [.060, 0, 0])
  add(loft(ribs, 10).rotateZ(-Math.PI / 2).translate(...BRACE.toArray()), frame)
  mergeStatic(barrel)
  barrel.visible = false
  const muzzle = socket(barrel, 'rey-grapple-muzzle', new T.Vector3(0, -MUZZLE, 0))
  socket(barrel, 'rey-grapple-brace', BRACE)
  return { barrel, muzzle, shell, core, palm, dock }
}
