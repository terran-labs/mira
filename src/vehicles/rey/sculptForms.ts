import * as T from 'three/webgpu'
import { ReyEyes } from './eyes'
import { frontOf, frontPatch, inlay, loft, oval, piping, plate, plateDepth, splitPlate, type Point, type Section } from './sculptGeometry'

export type SculptLevel = 0 | 1 | 2
export type Surface = 'ceramic' | 'suit' | 'shell' | 'metal' | 'tread' | 'gold' | 'amber'
  | 'core' | 'cyan' | 'skin' | 'mouth' | 'sclera' | 'iris' | 'irisRim' | 'pupil' | 'jawBlend' | 'jaw'
export type AddForm = (surface: Surface, geometry: T.BufferGeometry, localFrame?: T.Matrix4,
  shade?: (vertex: number) => Surface) => void

/** The tread plane in ankle space. The ankle pivot remains at the original rig position. */
export const REY_SCULPT_SOLE_Y = -.109
export const REY_SCULPT_SOLE_Z = -.039

const chest: readonly Section[] = [
  [-.06, 0, 0], [-.02, .125, .086], [.06, .137, .091, .012],
  [.15, .142, .108, .006], [.25, .181, .138, .004], [.34, .208, .145, .006],
  [.404, .211, .128, .009], [.445, .157, .109, .009], [.48, .098, .079, .005], [.49, 0, 0],
]

const skull: readonly Section[] = [
  [-.031, 0, 0], [-.019, .076, .074, .001], [.027, .071, .067, .003],
  [.074, .069, .070, .009], [.107, .079, .085, .007], [.134, .103, .108, -.013],
  [.153, .126, .136, -.029], [.179, .143, .158, -.032], [.20, .150, .161, -.035],
  [.218, .155, .150, -.027], [.238, .157, .130, -.015], [.262, .153, .114, .002],
  [.285, .140, .105, .006], [.306, .118, .093, .009], [.323, .085, .072, .013],
  [.334, .047, .042, .018], [.338, 0, 0, .019],
]

export function pelvisForms(add: AddForm, level: SculptLevel): void {
  add('suit', level === 2
    ? loft([[-.143, 0, 0], [-.093, .16, .11], [.053, .17, .106], [.123, 0, 0]], 4)
    : oval([0, -.017, 0], [.18, .132, .123], level === 0 ? 16 : 8, level === 0 ? 8 : 4))
  if (level !== 0) return
  add('ceramic', loft([[.014, .169, .114], [.036, .178, .121], [.061, .176, .12],
    [.078, .161, .108]], 20))
  add('gold', loft([[.031, .179, .122], [.036, .18, .123], [.041, .179, .122]], 20))
}

export function torsoForms(add: AddForm, level: SculptLevel): void {
  const profile = level === 0 ? chest
    : level === 1 ? chest.filter((_, i) => i !== 1 && i !== 4 && i !== 8)
      : [chest[0], chest[2], chest[5], chest[7], chest[9]]
  add(level === 2 ? 'suit' : 'shell', loft(profile, level === 0 ? 20 : level === 1 ? 10 : 4))
  if (level === 2) return

  const start = level === 0 ? 24 : 12
  // Ring includes the inward return at the top, where the gecko neck enters.
  const collar: readonly Section[] = [
    [.435, .126, .119, .005], [.451, .12, .114, .005], [.477, .115, .109, .005],
    [.501, .112, .105, .005], [.504, .103, .095, .005],
  ]
  add('ceramic', loft(collar, start))
  add('cyan', loft([[.497, .112, .105, .005], [.505, .114, .108, .005],
    [.511, .109, .103, .005], [.508, .101, .095, .005]], start))

  const chestFront = (x: number, y: number) => frontOf(profile, x, y)
  // The amber lens follows the breast. Only the gold lip rises above the inset.
  const hex = (rings: readonly (readonly [number, number, number])[]) =>
    frontPatch([0, .345], rings, chestFront, 6, Math.PI / 6)
  add('gold', hex([[.057, .057, .001], [.053, .053, .006], [.049, .049, .004]]))
  add('amber', hex([[.049, .049, .004], [.039, .039, .0035]]))
  add('core', hex([[.039, .039, .0035], [0, 0, .003]]))
  const seat = (x: number, y: number) => chestFront(x, y) + .0015
  const panel = (points: [number, number][], lift: number, bevel = .9) => {
    const face = plate(points, seat, lift, bevel)
    const edge = splitPlate(face)
    add('ceramic', face)
    add('gold', edge)
    return { face, edge }
  }
  // The gorget leads down from the collar into the core surround.
  panel([[-.104, .439], [-.057, .451], [.057, .451], [.104, .439], [.083, .404], [.047, .381],
    [0, .400], [-.047, .381], [-.083, .404]], .008)
  const collarFront = (x: number, y: number) => frontOf(collar, x, y) - .0025
  add('gold', inlay([[-.09, .487], [-.055, .484], [-.041, .475], [0, .473],
    [.041, .475], [.055, .484], [.09, .487]], .0045, collarFront))
  panel([[-.052, .249], [0, .260], [.052, .249], [.078, .218], [.064, .179],
    [.032, .150], [0, .142], [-.032, .150], [-.064, .179], [-.078, .218]], .010, .88)
  for (const side of [-1, 1]) {
    const wing: [number, number][] = [[.055, .443], [.087, .452], [.123, .445], [.158, .429],
      [.180, .409], [.191, .392], [.175, .378], [.146, .377], [.101, .387], [.064, .401]]
    const mirrored = (points: [number, number][]) => side === 1 ? points
      : points.map(([x, y]): [number, number] => [-x, y]).reverse()
    panel(mirrored(wing), .008)
    const breast: [number, number][] = [[.054, .373], [.111, .377], [.155, .368], [.178, .344],
      [.167, .302], [.149, .268], [.112, .246], [.078, .263], [.046, .288], [.055, .318]]
    const { face, edge } = panel(mirrored(breast), .010, .90)
    panel(mirrored([[.077, .224], [.113, .240], [.144, .247], [.143, .211], [.127, .174],
      [.101, .146], [.074, .140], [.070, .159], [.084, .201]]), .008, .89)
    const line = (color: Surface, points: readonly (readonly [number, number])[], width: number,
      surface: (x: number, y: number) => number) =>
      add(color, inlay(points.map(([x, y]) => [side * x, y]), width, surface))

    // Seat the traces against the curved facet they cross, including the inner bevel at the hex.
    const inset = (x: number, y: number) =>
      (plateDepth(face, x, y) ?? plateDepth(edge, x, y) ?? chestFront(x, y)) - .0011
    line('amber', [[.053, .354], [.062, .354], [.074, .352], [.086, .347], [.098, .347], [.110, .347]], .0065, inset)
    line('cyan', [[.116, .344], [.125, .340], [.129, .334]], .0042, inset)
    line('amber', [[.052, .313], [.062, .313], [.075, .313], [.087, .304], [.099, .300], [.113, .297]], .006, inset)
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
  return .00145 * cell * mask
}

/** Shade the existing skin vertices at build time, with no added surface thickness. */
function shadeSkin(add: AddForm, profile: readonly Section[], near: boolean): void {
  const sides = near ? 32 : 12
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
    const grain = .043 * cheeks * ends * Math.sin(theta * 12 + .52 * Math.cos(row))
    n.fromBufferAttribute(normal, i)
    n.x += grain * Math.sin(theta)
    n.z -= grain * Math.cos(theta)
    n.y += .018 * cheeks * ends * Math.sin(row + theta * 12)
    n.normalize()
    normal.setXYZ(i, n.x, n.y, n.z)
  }
  add('skin', geometry, undefined, i => {
    const front = -Math.sin((i % sides) * 2 * Math.PI / sides)
    const y = position.getY(i)
    // Shape the fade around the throat before the renderer interpolates the three palette colors.
    const throat = T.MathUtils.smoothstep(front, -.18, .95)
    const underJaw = 1 - T.MathUtils.smoothstep(y, .083 + .032 * throat, .179 + .019 * throat)
    const warmth = throat * underJaw
    if (warmth > .72) return 'jaw'
    if (warmth > .24) return 'jawBlend'
    return 'skin'
  })
}

export function headForms(add: AddForm, level: SculptLevel, offset: () => number): ReyEyes | undefined {
  if (level === 2) {
    add('skin', loft([skull[0], skull[2], skull[4], skull[7], skull[11], skull[13], skull[16]], 6))
    return
  }
  const dense = skull.flatMap((section, i) => i < 4 || i > 14 ? [section] : [
    interpolateHead(skull[i - 1], section, .5), section,
  ])
  const medium = [skull[0], skull[2], skull[4], skull[6], skull[8], skull[10], skull[12], skull[14], skull[16]]
  shadeSkin(add, level === 0 ? dense : medium, level === 0)
  const smile = [[-.118, .188], [-.086, .175], [-.044, .167], [0, .166],
    [.044, .167], [.086, .175], [.118, .188]] as const
  const profile = level === 0 ? skull : medium
  const face = (x: number, y: number) => frontOf(profile, x, y)
  const sides = level === 0 ? 16 : 10
  const eyes = level === 0 ? new ReyEyes(face, sides, offset) : undefined
  add('mouth', piping(smile.map(([x, y]): Point => [x, y, frontOf(profile, x, y) - .0017]),
    level === 0 ? .0029 : .004, 4, level === 0 ? 16 : 6))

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
  [-.175, .056, .058, .012], [-.081, .061, .062, .003], [-.007, .056, .059, -.006], [.053, 0, 0],
]
const upperArm: readonly Section[] = [
  [-.287, 0, 0], [-.256, .034, .039], [-.198, .041, .043, -.004],
  [-.103, .054, .052, -.004], [-.034, .064, .066], [.027, .058, .054], [.066, 0, 0],
]
const forearm: readonly Section[] = [
  [-.249, .027, .025], [-.22, .034, .031], [-.153, .039, .04],
  [-.079, .046, .045, -.004], [-.012, .044, .044], [.035, 0, 0],
]
const boot: readonly Section[] = [
  [REY_SCULPT_SOLE_Y, 0, 0, REY_SCULPT_SOLE_Z], [REY_SCULPT_SOLE_Y, .057, .101, -.04],
  [-.101, .066, .107, -.04], [-.085, .067, .105, -.04], [-.062, .062, .101, -.041],
  [-.037, .059, .088, -.032], [-.013, .057, .067, -.01], [.028, .056, .061, .001],
  [.076, .061, .062, .002], [.121, .062, .063, .005], [.130, .058, .059, .008],
  [.136, .051, .051, .010], cuff,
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
  const near = level === 0
  const middle = source[Math.floor(source.length / 2)]
  const sections = near ? source : [source[0], source[1], middle, source[source.length - 1]]
  const armored = level !== 2 && limb !== 'shin'
  const sides = limbSides(level)
  const form = loft(sections, sides)
  if (limb === 'shin') cuffNormals(form, sides, 0)
  add(armored ? 'shell' : 'suit', form)
  if (!near) return

  if (limb === 'upperArm') {
    add('shell', loft([[-.080, .054, .055], [-.060, .064, .065], [-.025, .071, .072],
      [.022, .064, .061], [.052, .035, .033], [.062, 0, 0]], 12))
  }

  if (armored) {
    const [top, bottom, width] = limb === 'thigh' ? [-.081, -.323, .047]
      : limb === 'upperArm' ? [-.079, -.221, .032] : [-.038, -.206, .029]
    const span = top - bottom
    const surface = (x: number, y: number) => frontOf(source, x, y) + .0015
    add('shell', plate([[-width * .59, top], [width * .45, top], [width * .92, top - span * .18],
      [width, top - span * .45], [width * .66, top - span * .75], [width * .19, bottom],
      [-width * .38, bottom + span * .05], [-width * .75, top - span * .70],
      [-width * .90, top - span * .34]], surface, .0085, .88))
    return
  }

  const [width, top, bottom] = [.054, .034, -.216]
  const mid = (top + bottom) / 2
  const surface = (x: number, y: number) => frontOf(source, x, y) + .003
  add('ceramic', plate([[-width * .6, top - .014], [width * .61, top], [width, mid + .024],
    [width * .50, bottom + .029], [0, bottom], [-width * .65, bottom + .053], [-width, mid]],
  surface, .009))
  add('metal', plate([[-width * .49, mid + .025], [0, mid - .016], [width * .53, mid + .026],
    [width * .42, mid + .006], [0, mid - .024], [-width * .40, mid + .005]].reverse() as [number, number][],
  surface, .010))
}

export function bootForms(add: AddForm, level: SculptLevel, side: number): void {
  // Keep the squared toe and tread, then round the shaft to match the shin exactly.
  const sides = limbSides(level)
  const foot: readonly Section[] = level === 0 ? boot.slice(3, 7)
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
  add('tread', loft(boot.slice(0, 4), 12, angle => .0025 * Math.cos(6 * angle), .73))
  add('amber', loft([[-.086, .0675, .1056, -.04], [-.081, .068, .107, -.04],
    [-.077, .0665, .105, -.04]], 12, undefined, .73))
  for (const y of [.055, .114]) {
    add('ceramic', loft([[y - .016, .061, .065, .002], [y - .011, .067, .071, .002],
      [y + .011, .067, .071, .002], y > .08 ? [y + .016, .056, .057, .008] : [y + .016, .060, .061, .002]], 8))
    const ring = new T.TorusGeometry(.023, .0032, 3, 10).rotateY(side * Math.PI / 2)
      .translate(side * .068, y, .007)
    add(y > .08 ? 'amber' : 'metal', ring)
  }
}

/** Solid, shallow silhouettes so the far draw reads from either side with normal culling. */
export function farCape(add: AddForm): void {
  add('shell', loft([[-.34, 0, 0, .33], [-.285, .282, .014, .303],
    [.035, .286, .018, .205], [.328, .265, .024, .13], [.449, .225, .031, .095],
    [.477, 0, 0, .09]], 4, undefined, .62))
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

export function handForms(add: AddForm, level: SculptLevel): void {
  const near = level === 0
  if (level === 2) return
  add('skin', oval([0, -.263, -.003], [.043, .039, .026], near ? 12 : 6, near ? 6 : 3))
  if (!near) return
  add('ceramic', loft([[-.247, .030, .028], [-.241, .035, .032],
    [-.215, .039, .036], [-.21, .035, .031]], 12))
  // Three matching fingers rotate out from evenly spaced knuckles.
  for (const finger of [-1, 0, 1]) {
    const frame = new T.Matrix4().makeRotationZ(finger * .33).setPosition(finger * .026, -.278, -.005)
    const digit = loft([[-.069, 0, 0], [-.064, .012, .010, -.008], [-.054, .015, .012, -.006],
      [-.041, .014, .013, -.003], [-.021, .013, .013], [0, .015, .013], [.01, 0, 0]], 8)
      .rotateZ(finger * .33).translate(finger * .026, -.278, -.005)
    add('skin', digit, frame)
  }
}
