import * as T from 'three/webgpu'
import { ReyEyes } from './eyes'
import { frontOf, frontPatch, inlay, loft, oval, piping, plate, plateDepth, type Point, type Section } from './sculptGeometry'

export type SculptLevel = 0 | 1 | 2
export type Surface = 'ceramic' | 'suit' | 'shell' | 'metal' | 'tread' | 'gold' | 'amber'
  | 'core' | 'cyan' | 'skin' | 'mouth' | 'sclera' | 'iris' | 'irisRim' | 'pupil' | 'jawBlend' | 'jaw'
export type AddForm = (surface: Surface, geometry: T.BufferGeometry, localFrame?: T.Matrix4,
  shade?: (vertex: number) => Surface) => void

/** The tread plane in ankle space. The ankle pivot remains at the original rig position. */
export const REY_SCULPT_SOLE_Y = -.109
export const REY_SCULPT_SOLE_Z = -.039

// The suit and armor must follow the same cross sections, including at lower detail.
export const chest: readonly Section[] = [
  [-.05, .184, .122], [.002, .155, .106], [.06, .137, .091, .012],
  [.15, .142, .108, .006], [.25, .181, .138, .004], [.312, .201, .145, .006],
  [.34, .208, .145, .006], [.404, .211, .128, .009], [.445, .157, .109, .009],
  [.472, .103, .088, .005], [.501, .076, .074, .006],
]

export function chestRow(level: SculptLevel, row: number): boolean {
  return level === 0 || (![6, 7, 9].includes(row) && (level === 1 || ![0, 2, 4].includes(row)))
}

const skull: readonly Section[] = [
  [-.031, 0, 0], [-.019, .076, .074, .001], [.027, .071, .067, .003],
  [.074, .069, .070, .009], [.107, .079, .085, .007], [.134, .103, .108, -.013],
  [.153, .126, .136, -.029], [.179, .143, .158, -.032], [.20, .150, .161, -.035],
  [.218, .155, .150, -.027], [.238, .157, .130, -.015], [.262, .153, .114, .002],
  [.285, .140, .105, .006], [.306, .118, .093, .009], [.323, .085, .072, .013],
  [.334, .047, .042, .018], [.338, 0, 0, .019],
]

export function pelvisForms(add: AddForm, level: SculptLevel): void {
  if (level !== 0) return
  // Match the waist's 24 samples and share a rim at the change of finish.
  const edge = [.030, .190, .128] as const
  add('gold', loft([[.021, .187, .124], edge], 24))
  add('ceramic', loft([edge, [.039, .187, .126], [.069, .169, .116], [.078, .160, .110]], 24))
}

export function torsoForms(add: AddForm, level: SculptLevel): void {
  const profile = chest.filter((_, row) => chestRow(level, row))
  if (level === 2) {
    add('amber', frontPatch([0, .345], [[.05, .05, .008], [0, 0, .008]],
      (x, y) => frontOf(profile, x, y), 6, Math.PI / 6))
    return
  }

  const start = level === 0 ? 16 : 8
  // Ring includes the inward return at the top, where the gecko neck enters.
  const collar: readonly Section[] = [
    [.435, .126, .119, .005], [.451, .12, .114, .005], [.477, .115, .109, .005],
    [.501, .112, .105, .005], [.504, .103, .095, .005],
  ]
  add('ceramic', loft(level === 0 ? collar : [collar[0], collar[3], collar[4]], start))
  add('cyan', loft([[.497, .112, .105, .005], [.505, .114, .108, .005],
    [.511, .109, .103, .005], [.508, .101, .095, .005]], start))

  const chestFront = (x: number, y: number) => frontOf(profile, x, y)
  // The amber lens follows the breast. Only the gold lip rises above the inset.
  const hex = (rings: readonly (readonly [number, number, number])[]) => {
    const g = frontPatch([0, .345], rings, chestFront, 6, Math.PI / 6)
    g.userData.reyLens = true
    return g
  }
  add('gold', hex([[.057, .057, .004], [.053, .053, .016], [.049, .049, .013]]))
  add('amber', hex([[.049, .049, .013], [.039, .039, .012]]))
  add('core', hex([[.039, .039, .012], [0, 0, .012]]))
  const seat = (x: number, y: number) => chestFront(x, y) - .003
  const panel = (points: [number, number][]) => {
    const face = plate(points, seat, .012, .84, level === 0 ? 'rolled' : 'simple')
    add('ceramic', face)
    return face
  }
  // Leave a channel under the neck ring and follow the six sides of the lens.
  panel([[-.086, .427], [0, .429], [.086, .427], [.064, .407], [.036, .390],
    [0, .406], [-.036, .390], [-.064, .407]])
  const collarFront = (x: number, y: number) => frontOf(collar, x, y) - .0025
  if (level === 0) add('gold', inlay([[-.09, .487], [-.055, .484], [-.041, .475], [0, .473],
    [.041, .475], [.055, .484], [.09, .487]], .0045, collarFront))
  panel([[-.044, .262], [0, .276], [.044, .262], [.071, .221], [.053, .176],
    [0, .147], [-.053, .176], [-.071, .221]])
  for (const side of [-1, 1]) {
    const mirrored = (points: [number, number][]) => side === 1 ? points
      : points.map(([x, y]): [number, number] => [-x, y]).reverse()
    const face = panel(mirrored([[.056, .375], [.090, .412], [.123, .402], [.147, .37],
      [.158, .332], [.144, .285], [.106, .251], [.069, .266], [.043, .297], [.056, .315]]))
    if (level === 1) continue
    panel(mirrored([[.081, .226], [.122, .249], [.139, .224], [.118, .173],
      [.081, .144], [.064, .17]]))
    const line = (color: Surface, points: [number, number][], width: number) =>
      add(color, inlay(mirrored(points), width,
        (x, y) => (plateDepth(face, x, y) ?? seat(x, y)) - .0013))
    line('amber', [[.064, .354], [.076, .352], [.088, .347], [.101, .347], [.113, .347]], .005)
    line('cyan', [[.117, .344], [.125, .340], [.129, .334]], .0042)
    line('amber', [[.062, .313], [.075, .313], [.087, .304], [.099, .300], [.113, .297]], .005)
  }
}

function interpolateHead(a: Section, b: Section, t: number): Section {
  return [T.MathUtils.lerp(a[0], b[0], t), T.MathUtils.lerp(a[1], b[1], t),
    T.MathUtils.lerp(a[2], b[2], t), T.MathUtils.lerp(a[3] ?? 0, b[3] ?? 0, t)]
}

/** Shallow staggered scales. Fade on the lower jaw and eye field so the expression reads cleanly. */
function scales(angle: number, y: number): number {
  const row = (y + .02) / .015
  const column = angle * 11 / (2 * Math.PI) + .24 * Math.cos(row * Math.PI)
  const cell = Math.sin(Math.PI * column) ** 2 * Math.sin(Math.PI * row) ** 2
  const front = T.MathUtils.smoothstep(-Math.sin(angle), .24, .83)
  const mask = 1 - front * T.MathUtils.smoothstep(y, .12, .17) * (1 - T.MathUtils.smoothstep(y, .292, .325))
  return .0019 * cell * mask * T.MathUtils.smoothstep(y, 0, .05)
}

/** Shade the existing skin vertices at build time, with no added surface thickness. */
function shadeSkin(add: AddForm, profile: readonly Section[], near: boolean): void {
  const sides = near ? 28 : 12
  const geometry = loft(profile, sides, near ? scales : undefined)
  const { position, normal } = geometry.attributes
  const n = new T.Vector3()
  for (let i = 0; near && i < position.count; i++) {
    const theta = (i % sides) * 2 * Math.PI / sides
    const y = position.getY(i)
    const front = -Math.sin(theta)
    const cheeks = 1 - T.MathUtils.smoothstep(front, .34, .90) * T.MathUtils.smoothstep(y, .14, .20)
    const ends = T.MathUtils.smoothstep(y, -.031, .075) * (1 - T.MathUtils.smoothstep(y, .30, .338))
    const row = (y + .02) * 230
    const grain = .093 * cheeks * ends * Math.sin(theta * 13 + 1.45 * Math.cos(row))
    n.fromBufferAttribute(normal, i)
    n.x += grain * Math.sin(theta)
    n.z -= grain * Math.cos(theta)
    n.y += .052 * cheeks * ends * Math.sin(row + theta * 11)
    n.normalize()
    normal.setXYZ(i, n.x, n.y, n.z)
  }
  add('skin', geometry, undefined, i => {
    const front = -Math.sin((i % sides) * 2 * Math.PI / sides)
    const y = position.getY(i)
    // Shape the fade around the throat before the renderer interpolates the three palette colors.
    const throat = T.MathUtils.smoothstep(front, -.28, .83)
    const underJaw = 1 - T.MathUtils.smoothstep(y, .108 + .042 * throat, .191 - .011 * throat)
    const warmth = throat * underJaw
    if (warmth > .66) return 'jaw'
    if (warmth > .19) return 'jawBlend'
    return 'skin'
  })
}

export function headForms(add: AddForm, level: SculptLevel, offset: () => number): ReyEyes | undefined {
  if (level === 2) {
    const profile = [skull[1], skull[2], skull[4], skull[7], skull[11], skull[13], skull[16]]
    add('skin', loft(profile, 8))
    for (const side of [-1, 1]) {
      const center = [side * .083, .264] as const
      const face = (x: number, y: number) => frontOf(profile, x, y)
      add('irisRim', frontPatch(center, [[.036, .042, .006], [0, 0, .008]], face, 6))
    }
    return
  }
  const dense = skull.flatMap((section, i) => i < 6 || i > 11 ? [section] : [
    interpolateHead(skull[i - 1], section, .5), section,
  ])
  const medium = [skull[1], skull[2], skull[4], skull[6], skull[8], skull[10], skull[12], skull[14], skull[16]]
  shadeSkin(add, level === 0 ? dense.slice(1) : medium, level === 0)
  const smile = [[-.118, .188], [-.086, .175], [-.044, .167], [0, .166],
    [.044, .167], [.086, .175], [.118, .188]] as const
  const profile = level === 0 ? skull : medium
  const face = (x: number, y: number) => frontOf(profile, x, y)
  const sides = level === 0 ? 16 : 8
  const eyes = level === 0 ? new ReyEyes(face, sides, offset) : undefined
  add('mouth', piping(smile.map(([x, y]): Point => [x, y, frontOf(profile, x, y) - .0017]),
    level === 0 ? .0029 : .004, 4, level === 0 ? 16 : 6))

  if (level === 0) {
    const lip = smile.map(([x, y]): [number, number] => [x * .96, y - .005])
    add('jaw', inlay(lip, .006, (x, y) => face(x, y) - .0022))
  }

  for (const side of [-1, 1]) {
    const near = level === 0
    const center = [side * .083, .264] as const
    const eyeBand = (rings: readonly (readonly [number, number, number])[]) =>
      frontPatch(center, rings, face, sides)
    // The moving lid starts under the roll of skin. Recess the white below both
    // layers so no sample on the socket seam can show through during a blink.
    const rimSides = eyes?.lidSides ?? sides
    const lid = frontPatch(center, [[.050, .053, 0], [.047, .050, .007],
      eyes ? [.040, .042, .005] : [.042, .044, .004]], face, rimSides)
    if (near) {
      const normals = lid.getAttribute('normal')
      const n = new T.Vector3()
      // Tip the upper inner lip away from overhead light while leaving the outline intact.
      for (let i = 2 * rimSides; i < 3 * rimSides; i++) {
        n.fromBufferAttribute(normals, i)
        n.y -= .28 * Math.max(0, Math.sin((i % rimSides) * 2 * Math.PI / rimSides))
        n.normalize()
        normals.setXYZ(i, n.x, n.y, n.z)
      }
    }
    add('skin', lid)
    if (eyes) add('skin', eyes.lids(center))
    add('sclera', eyeBand([[.042, .044, eyes ? .0025 : .004], [.030, .035, .0055]]))
    add('irisRim', eyeBand([[.030, .035, .0055], [.027, .032, .006]]))
    const irisShade = (i: number): Surface =>
      i < sides || Math.sin((i % sides) * 2 * Math.PI / sides) > .70 ? 'irisRim' : 'iris'
    add('iris', eyeBand([[.027, .032, .006], [.015, .021, .007]]), undefined, irisShade)
    add('pupil', eyeBand([[.015, .021, .007], [0, 0, .007]]))
    add('sclera', frontPatch([center[0] - .007, center[1] + .013],
      [[.0065, .007, .008], [0, 0, .0085]], face, near ? 8 : 6))
    eyes?.endEye()
    if (!near) continue
    // Two staggered rows of small pale scales follow the lower socket.
    for (const [x, y, size] of [[.075, .205, .003], [.088, .203, .004], [.101, .206, .0045],
      [.113, .212, .004], [.124, .221, .0035], [.095, .196, .0025], [.107, .199, .003]]) {
      add('jawBlend', frontPatch([side * x, y], [[size, size * .82, .001], [0, 0, .002]], face, 6))
    }
    const nx = side * .043, ny = .216
    add('mouth', oval([nx, ny, frontOf(skull, nx, ny)], [.007, .0048, .0035], 8, 5, -side * .49))
  }
  return eyes
}

const thigh: readonly Section[] = [
  [-.42, 0, 0], [-.385, .049, .05, -.003], [-.325, .057, .058, -.008],
  [-.215, .072, .071, -.011], [-.119, .082, .08, -.006], [-.038, .085, .078],
  [.022, .061, .059], [.062, 0, 0],
]
// Both materials end on this same loop. No buried shin or flat lid across the opening.
const cuff = [.139, .051, .051, .010] as const
const shinAboveCuff: readonly Section[] = [
  [-.175, .056, .058, .012], [-.081, .061, .062, .003], [-.034, .057, .058, -.003],
  [0, .057, .059, -.006], [.03, .057, .058, -.007], [.055, .057, .058, -.008],
]
const upperArm: readonly Section[] = [
  [-.287, 0, 0], [-.256, .042, .043], [-.198, .041, .043, -.004],
  [-.103, .054, .052, -.004], [-.034, .066, .067], [.027, .058, .054], [.066, 0, 0],
]
const forearm: readonly Section[] = [
  [-.249, .027, .025], [-.22, .034, .031], [-.153, .039, .04],
  [-.079, .046, .045, -.004], [-.012, .044, .044], [.035, 0, 0],
]
const boot: readonly Section[] = [
  [REY_SCULPT_SOLE_Y, 0, 0, REY_SCULPT_SOLE_Z], [REY_SCULPT_SOLE_Y, .057, .101, -.04],
  [-.101, .066, .107, -.04], [-.085, .067, .105, -.04], [-.062, .062, .101, -.041],
  [-.036, .058, .088, -.032], [-.011, .054, .066, -.011], [.016, .050, .056, -.001],
  [.044, .048, .051, .004], [.077, .053, .054, .008], [.111, .054, .055, .009], cuff,
]

function limbSides(level: SculptLevel): number {
  return level === 0 ? 12 : level === 1 ? 6 : 4
}

// The two open ends would otherwise shade from opposite one-sided triangle fans.
// At the narrowest part of the collar both surfaces have the same radial normal.
function cuffNormals(g: T.BufferGeometry, sides: number, start: number): void {
  for (let i = 0; i < sides; i++) {
    const angle = i * 2 * Math.PI / sides
    g.attributes.normal.setXYZ(start + i, Math.cos(angle), 0, Math.sin(angle))
  }
}

export function limbForms(add: AddForm, level: SculptLevel, limb: 'thigh' | 'shin' | 'upperArm' | 'forearm',
  ankleY = 0): void {
  const source: readonly Section[] = limb === 'shin'
    ? [[ankleY + cuff[0], cuff[1], cuff[2], cuff[3]], ...shinAboveCuff]
    : { thigh, upperArm, forearm }[limb]
  if (level !== 0) return
  if (limb === 'forearm') {
    add('ceramic', loft([[-.247, .033, .028], [-.241, .037, .032],
      [-.215, .039, .036], [-.21, .035, .031]], 12))
  }
  const armored = limb !== 'shin'
  if (armored) {
    const [top, bottom, width] = limb === 'thigh' ? [-.081, -.323, .047]
      : limb === 'upperArm' ? [-.079, -.221, .032] : [-.038, -.206, .029]
    const span = top - bottom
    const surface = (x: number, y: number) => frontOf(source, x, y) - .002
    add('shell', plate([[-width * .59, top], [width * .45, top], [width * .92, top - span * .18],
      [width, top - span * .45], [width * .66, top - span * .75], [width * .19, bottom],
      [-width * .38, bottom + span * .05], [-width * .75, top - span * .70],
      [-width * .90, top - span * .34]], surface, .0085, .88))
    return
  }

  const [width, top, bottom] = [.044, .032, -.209]
  const mid = (top + bottom) / 2
  const surface = (x: number, y: number) => frontOf(source, x, y) - .002
  add('ceramic', plate([[-width * .6, top - .014], [width * .61, top], [width, mid + .024],
    [width * .50, bottom + .029], [0, bottom], [-width * .65, bottom + .053], [-width, mid]],
  surface, .009))
}

export function bootForms(add: AddForm, level: SculptLevel): void {
  // The tread, luminous welt and vamp meet on the same loops. The soft
  // waist above the instep bends with the ankle and rounds into the shin.
  const sides = limbSides(level)
  const foot: readonly Section[] = level === 0
    ? [[-.079, .067, .105, -.04], ...boot.slice(4, 7)]
    : [boot[0], [REY_SCULPT_SOLE_Y, .066, .107, -.04], boot[4]]
  const shaft = level === 0 ? boot.slice(7) : [boot[7], boot[9], cuff]
  const shell = loft([...foot, ...shaft], sides)
  const toe = loft(foot, sides, undefined, .73)
  shell.attributes.position.array.set(toe.attributes.position.array)
  toe.dispose()
  shell.computeVertexNormals()
  cuffNormals(shell, sides, shell.attributes.position.count - sides)
  add('metal', shell)
  if (level !== 0) return
  add('tread', loft(boot.slice(0, 4), sides, (angle, y) => y < boot[3][0] ? .0025 * Math.cos(6 * angle) : 0, .73))
  add('amber', loft([boot[3], foot[0]], sides, undefined, .73))
}

/** Solid, shallow silhouettes so the far draw reads from either side with normal culling. */
export function farCape(add: AddForm): void {
  const cape = loft([[-.34, 0, 0, .33], [-.285, .282, .014, .303],
    [.035, .286, .018, .205], [.328, .265, .024, .13], [.449, .225, .031, .095],
    [.477, 0, 0, .09]], 4, undefined, .62)
  cape.userData.reyCape = true
  add('shell', cape)
}

export function farTail(add: AddForm): void {
  // Match the drape's resting pelvis-space tip after rotating loft Y into local +Z.
  add('skin', loft([[.06, 0, 0, .02], [.115, .065, .057, .043], [.16, .049, .044, .189],
    [.229, .033, .029, .347], [.326, .016, .014, .483], [.455, 0, 0, .565]], 5)
    .rotateX(Math.PI / 2))
}

export function farBoard(add: AddForm): void {
  add('cyan', loft([[-.86, 0, 0, -.085], [-.785, .155, .017, -.069], [-.59, .234, .018, -.012],
    [0, .206, .018], [.59, .234, .018, -.012], [.785, .155, .017, -.069], [.86, 0, 0, -.085]], 4)
    .rotateX(Math.PI / 2))
}
