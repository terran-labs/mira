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
  const brass = setRole(new T.MeshStandardMaterial({ color: 0xd89b50, roughness: .32, metalness: .55 }), 'trim')
  const core = setRole(new T.MeshStandardMaterial({ color: 0x49e6ff, emissive: 0x49e6ff, emissiveIntensity: 1.45 }), 'glow')
  const add = (g: T.BufferGeometry, m: T.Material) => barrel.add(new T.Mesh(g, m))
  const band = (m: T.Material, ...profile: [number, number][]) =>
    add(loft(profile.map(([y, r]) => [y, r, r]), 24), m)

  // Recessed lens, stepped ceramic lip, narrow luminous seals and a dark waist.
  band(core, [-MUZZLE, 0], [-MUZZLE, .024])
  band(frame, [-MUZZLE, .024], [-.254, .030], [-.254, .037], [-.251, .039])
  band(core, [-.251, .039], [-.251, .045], [-.244, .047])
  band(shell, [-.244, .047], [-.239, .055], [-.218, .055], [-.214, .051])
  band(brass, [-.214, .051], [-.209, .051], [-.205, .044])
  band(frame, [-.205, .044], [-.196, .041], [-.133, .041], [-.128, .045])
  band(core, [-.128, .045], [-.118, .045])
  band(shell, [-.118, .045], [-.110, .055], [-.094, .055], [-.087, .043])
  band(frame, [-.087, .043], [-.084, .039], [-.084, 0])

  // Three slanted charge bars sit on the exposed side of the receiver.
  for (const y of [-.185, -.169, -.153]) {
    add(loft([[-.003, 0, 0], [-.002, .015, .003], [.002, .015, .003], [.003, 0, 0]], 6, undefined, .45)
      .rotateZ(-.36).translate(0, y, .040), core)
  }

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
    rail(shell, [[-.206, 0, 0, 0, s * .054], [-.186, .008, .021, 0, s * .058],
      [-.113, .009, .026, 0, s * .071], [-.091, .009, .027, 0, s * .084],
      [end + .009, .009, .027, 0, s * .085], [end + .019, 0, 0, 0, s * .082]])
    const pin = (m: T.Material, r: number, length: number) =>
      add(loft([[-length, 0, 0], [-length, r * .84, r * .84], [-length + .002, r, r],
        [length - .002, r, r], [length, r * .84, r * .84], [length, 0, 0]], 8)
        .rotateX(Math.PI / 2).translate(s * .07, end, 0), m)
    pin(brass, .014, .029)
    pin(frame, .010, .030)
    pin(core, .006, .031)
    add(loft([[-.005, .017, .017], [-.003, .019, .019], [.003, .019, .019], [.005, .017, .017]], 10)
      .rotateZ(RAKE - Math.PI / 2).translate(s * .042, -s * .042, 0), brass)

    // Standoffs leave a finger-width channel between the barrel and the rail.
    add(loft([[-.113, 0, 0], [-.113, .011, .017], [-.108, .014, .022], [-.087, .014, .022],
      [-.023, .016, .031], [-.014, 0, 0]], 8, undefined, .52)
      .rotateX(Math.PI / 2).translate(s * .054, BRACE.y, 0), shell)
  }
  const ribs: Section[] = [[-.055, 0, 0], [-.051, .016, .016]]
  for (let i = -2; i <= 2; i++) {
    const x = i * .016
    ribs.push([x - .006, .015, .015], [x, .017, .017], [x + .004, .017, .017])
  }
  ribs.push([.051, .016, .016], [.055, 0, 0])
  add(loft(ribs, 10).rotateZ(-Math.PI / 2).translate(...BRACE.toArray()), frame)
  mergeStatic(barrel)
  barrel.visible = false
  const muzzle = socket(barrel, 'rey-grapple-muzzle', new T.Vector3(0, -MUZZLE, 0))
  socket(barrel, 'rey-grapple-brace', BRACE)
  return { barrel, muzzle, shell, core, palm, dock }
}
