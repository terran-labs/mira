import * as T from 'three/webgpu'
import { mergeStatic } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import { DUNE } from './suitColors'
import { loft, piping, type Section } from './sculptGeometry'

// Wrist space. The grip crosses the palm along X. The fingers start on
// the positive Z side and curl around the front of the handle toward -Z.
export const WRIST_Y = -.236
export const GRIP_Y = -.044
export const GRIP_Z = -.040
const RADIUS = .016
const BORE = .096
const MUZZLE = -.181

/** Closed pose in elbow space, with the same vertex order as the open digit.
 * The index reaches the trigger while the other two pads close on the rubber. */
export function heldDigit(open: T.BufferGeometry, finger: number): T.BufferGeometry {
  const grip = open.clone()
  const profile = [0, .008, .012, .012, .012, .013, .010, 0]
  const angle = [3.19, 2.87, 2.42, 1.84, 1.02, .33, .03, -.14]
  const sides = grip.attributes.position.count / profile.length
  for (let row = 0; row < angle.length; row++) {
    const trigger = finger === 1 ? Math.sin(Math.max(0, angle[row])) ** 2 : 0
    for (let j = 0; j < sides; j++) {
      const a = j * 2 * Math.PI / sides
      const r = RADIUS + .011 + profile[row] * Math.sin(a)
      grip.attributes.position.setXYZ(row * sides + j,
        finger * .025 + .008 * trigger + profile[row] * Math.cos(a),
        WRIST_Y + GRIP_Y - r * Math.sin(angle[row]) - .013 * trigger,
        GRIP_Z + r * Math.cos(angle[row]))
    }
  }
  grip.computeVertexNormals()
  return grip
}

/** Build one packed draw. The handle centre is the local origin. */
export function grappleLauncher(wrist: T.Group, pelvis: T.Group) {
  const barrel = new T.Group()
  barrel.name = 'rey-grapple'
  const palm = new T.Group()
  palm.name = 'rey-grip'
  palm.position.set(0, GRIP_Y, GRIP_Z)
  wrist.add(palm)
  const dock = new T.Group()
  dock.name = 'rey-grapple-dock'
  // Seat the inner receiver rail against the hip seam when both hands are overhead.
  dock.position.set(.201, .035, BORE)
  dock.rotation.y = Math.PI / 2
  pelvis.add(dock)
  palm.add(barrel)

  const shell = setRole(new T.MeshStandardMaterial({ color: DUNE.ceramic, roughness: .52 }), 'trim')
  const frame = setRole(new T.MeshStandardMaterial({ color: DUNE.metal, metalness: .19, roughness: .51 }), 'trim')
  const trim = setRole(new T.MeshStandardMaterial({ color: DUNE.champagne, metalness: .24, roughness: .45 }), 'trim')
  const core = setRole(new T.MeshStandardMaterial({ color: 0x49e6ff, emissive: 0x49e6ff, emissiveIntensity: 1.8 }), 'glow')
  const add = (geometry: T.BufferGeometry, material: T.Material) => barrel.add(new T.Mesh(geometry, material))
  const handle = (material: T.Material, sections: Section[]) =>
    add(loft(sections, 8, undefined, .82).rotateZ(-Math.PI / 2), material)
  handle(frame, [[-.062, 0, 0], [-.058, .022, .018], [-.044, .018, .016],
    [0, RADIUS, RADIUS], [.045, .017, .016], [.062, .034, .023], [.075, .034, .024]])
  handle(trim, [[-.056, .023, .019], [-.050, .021, .018]])
  // A narrow bow protects the trigger without hiding the index finger.
  add(piping([[.006, -.014, 0], [.010, -.047, 0], [.021, -.059, 0],
    [.046, -.059, 0], [.062, -.051, 0]], .005, 5, 6), frame)
  add(piping([[.050, -.029, 0], [.035, -.032, 0], [.026, -.024, 0]], .005, 5), trim)

  // Continuous lathed receiver with stepped seals and a recessed luminous iris.
  const band = (material: T.Material, ...rows: [number, number][]) =>
    add(loft(rows.map(([y, r]) => [y, r, r]), 10).translate(BORE, 0, 0), material)
  band(core, [MUZZLE, 0], [MUZZLE, .020])
  band(frame, [MUZZLE, .020], [-.186, .024], [-.186, .034], [-.179, .039])
  band(core, [-.179, .039], [-.172, .042])
  band(shell, [-.172, .042], [-.165, .047], [-.145, .047], [-.141, .037])
  band(frame, [-.141, .037], [-.102, .035], [-.096, .039])
  band(core, [-.096, .039], [-.084, .039])
  band(shell, [-.084, .039], [-.073, .047], [.024, .045], [.036, .037])
  band(trim, [.036, .037], [.041, .036])
  band(frame, [.041, .036], [.052, .029], [.052, 0])
  for (const side of [-1, 1]) {
    const rail = loft([[-.154, 0, 0], [-.140, .009, .006], [-.069, .011, .007],
      [.005, .008, .006], [.019, 0, 0]], 6, undefined, .52)
    add(rail.translate(BORE, 0, side * .042), frame)
    add(new T.BoxGeometry(.005, .050, .003).translate(BORE, -.037, side * .049), core)
    // Three stepped vents follow the narrower front shroud.
    for (let i = 0; i < 3; i++) {
      add(new T.BoxGeometry(.023, .004, .005).rotateZ(.32)
        .translate(BORE, -.107 - .011 * i, side * .035), trim)
    }
  }
  mergeStatic(barrel)
  barrel.visible = false
  const muzzle = new T.Group()
  muzzle.name = 'rey-grapple-muzzle'
  muzzle.position.set(BORE, MUZZLE, 0)
  barrel.add(muzzle)
  return { barrel, core, shell, muzzle, palm, dock, bore: new T.Vector3(BORE, GRIP_Y, GRIP_Z) }
}
