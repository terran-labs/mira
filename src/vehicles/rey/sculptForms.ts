import * as T from 'three/webgpu'
import { frontOf, frontPatch, inlay, loft, oval, piping, plate, type Point, type Section } from './sculptGeometry'

export type SculptLevel = 0 | 1 | 2
export type Surface = 'ceramic' | 'suit' | 'shell' | 'metal' | 'tread' | 'gold' | 'amber'
  | 'core' | 'cyan' | 'skin' | 'mouth' | 'sclera' | 'iris' | 'irisRim' | 'pupil'
export type AddForm = (surface: Surface, geometry: T.BufferGeometry, localFrame?: T.Matrix4) => void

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
  add(level === 0 ? 'shell' : 'suit', loft(profile, level === 0 ? 20 : level === 1 ? 10 : 4))
  if (level === 2) return

  const start = level === 0 ? 24 : 12
  // Ring includes the inward return at the top, where the gecko neck enters.
  const collar: readonly Section[] = [
    [.435, .126, .119, .005], [.451, .12, .114, .005], [.477, .115, .109, .005],
    [.501, .112, .105, .005], [.504, .103, .095, .005],
  ]
  add(level === 0 ? 'shell' : 'ceramic', loft(collar, start))
  add('cyan', loft([[.497, .112, .105, .005], [.505, .114, .108, .005],
    [.511, .109, .103, .005], [.508, .101, .095, .005]], start))

  const chestFront = (x: number, y: number) => frontOf(profile, x, y)
  // The amber lens follows the breast. Only the gold lip rises above the inset.
  const hex = (rings: readonly (readonly [number, number, number])[]) =>
    frontPatch([0, .345], rings, chestFront, 6, Math.PI / 6)
  add('gold', hex([[.057, .057, .001], [.053, .053, .006], [.049, .049, .004]]))
  add('amber', hex([[.049, .049, .004], [.039, .039, .0035]]))
  add('core', hex([[.039, .039, .0035], [0, 0, .003]]))
  if (level !== 0) return

  const seat = (x: number, y: number) => chestFront(x, y) + .002
  const corslet = (x: number, y: number) => chestFront(x, y) - .0035
  const collarFront = (x: number, y: number) => frontOf(collar, x, y) - .002
  for (const side of [-1, 1]) {
    const wing: [number, number][] = [[.055, .443], [.087, .452], [.123, .445], [.158, .429],
      [.180, .409], [.191, .392], [.175, .378], [.146, .377], [.101, .387], [.064, .401]]
    const mirrored = (points: [number, number][]) => side === 1 ? points
      : points.map(([x, y]): [number, number] => [-x, y]).reverse()
    add('shell', plate(mirrored(wing), seat, .006))
    const line = (color: Surface, points: readonly (readonly [number, number])[], width: number,
      surface = corslet) => add(color, inlay(points.map(([x, y]) => [side * x, y]), width,
      color === 'gold' ? surface : (x, y) => surface(x, y) - .0008))

    // The chest stays continuous between narrow panel joints. Light occupies only short stretches.
    line('gold', [[.017, .296], [.030, .260], [.066, .246], [.108, .221], [.157, .244], [.173, .271]], .0032)
    line('gold', [[.042, .332], [.071, .327], [.092, .305], [.123, .294], [.153, .314], [.180, .317]], .003)
    line('gold', [[.017, .294], [.014, .260], [.026, .227], [.049, .202], [.085, .193], [.116, .164], [.123, .13]], .0028)
    line('gold', [[.016, .260], [.037, .253], [.068, .243], [.1, .251]], .0026)
    line('amber', [[.052, .36], [.068, .359], [.091, .348], [.111, .349]], .0028)
    line('amber', [[.085, .31], [.095, .300], [.123, .290], [.136, .298]], .0030)
    line('amber', [[.139, .238], [.151, .244], [.160, .252]], .0026)
    line('cyan', [[.116, .344], [.122, .341], [.125, .331]], .0026)
    line('cyan', [[.068, .232], [.076, .229], [.085, .229]], .0024)
    line('gold', [[0, .473], [.035, .474], [.046, .484], [.080, .486], [.100, .491]], .0026, collarFront)
    line('amber', [[.047, .452], [.056, .464], [.081, .470], [.097, .475]], .0028, collarFront)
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

export function headForms(add: AddForm, level: SculptLevel): void {
  if (level === 2) {
    add('skin', loft([skull[0], skull[2], skull[4], skull[7], skull[11], skull[13], skull[16]], 6))
    return
  }
  const dense = skull.flatMap((section, i) => i < 4 || i > 14 ? [section] : [
    interpolateHead(skull[i - 1], section, .5), section,
  ])
  const medium = [skull[0], skull[2], skull[4], skull[6], skull[8], skull[10], skull[12], skull[14], skull[16]]
  add('skin', level === 0 ? loft(dense, 32, scales) : loft(medium, 12))
  const smile = [[-.118, .188], [-.086, .175], [-.044, .167], [0, .166],
    [.044, .167], [.086, .175], [.118, .188]] as const
  const profile = level === 0 ? skull : medium
  add('mouth', piping(smile.map(([x, y]): Point => [x, y, frontOf(profile, x, y) - .0017]),
    level === 0 ? .0029 : .004, 4, level === 0 ? 16 : 6))

  for (const side of [-1, 1]) {
    const near = level === 0
    const center = [side * .083, .264] as const
    const face = (x: number, y: number) => frontOf(profile, x, y)
    const eyeBand = (rings: readonly (readonly [number, number, number])[]) =>
      frontPatch(center, rings, face, near ? 16 : 10)
    // Contiguous bands share the face curvature. A shallow roll of skin wraps the sclera.
    add('skin', eyeBand([[.050, .053, 0], [.047, .050, .007], [.042, .044, .004]]))
    add('sclera', eyeBand([[.042, .044, .004], [.030, .035, .0055]]))
    add('irisRim', eyeBand([[.030, .035, .0055], [.027, .032, .006]]))
    add('iris', eyeBand([[.027, .032, .006], [.015, .021, .007]]))
    add('pupil', eyeBand([[.015, .021, .007], [0, 0, .007]]))
    add('sclera', frontPatch([center[0] - .007, center[1] + .013],
      [[.0065, .007, .008], [0, 0, .0085]], face, near ? 8 : 6))
    if (!near) continue
    const nx = side * .043, ny = .216
    add('mouth', oval([nx, ny, frontOf(skull, nx, ny)], [.007, .0048, .0035], 8, 5, -side * .49))
  }
}

const thigh: readonly Section[] = [
  [-.42, 0, 0], [-.385, .049, .05, -.003], [-.325, .057, .058, -.008],
  [-.215, .072, .071, -.011], [-.119, .082, .08, -.006], [-.038, .085, .078],
  [.022, .061, .059], [.062, 0, 0],
]
const shin: readonly Section[] = [
  [-.38, 0, 0], [-.357, .043, .047], [-.264, .045, .043, .009],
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
  [.076, .061, .062, .002], [.128, .064, .064, .003], [.137, .063, .063, .003], [.139, 0, 0, .003],
]

export function limbForms(add: AddForm, level: SculptLevel, limb: 'thigh' | 'shin' | 'upperArm' | 'forearm'): void {
  const source = { thigh, shin, upperArm, forearm }[limb]
  const near = level === 0
  const middle = source[Math.floor(source.length / 2)]
  const sections = near ? source : [source[0], source[1], middle, source[source.length - 1]]
  const armored = near && limb !== 'shin'
  add(armored ? 'shell' : 'suit', loft(sections, near ? 12 : level === 1 ? 6 : 4))
  if (!near) return

  if (limb === 'upperArm') {
    add('shell', loft([[-.080, .054, .055], [-.060, .064, .065], [-.025, .071, .072],
      [.022, .064, .061], [.052, .035, .033], [.062, 0, 0]], 12))
  }

  if (armored) {
    const [top, bottom, width] = limb === 'thigh' ? [-.081, -.323, .047]
      : limb === 'upperArm' ? [-.079, -.221, .032] : [-.038, -.206, .029]
    const span = top - bottom
    const surface = (x: number, y: number) => frontOf(source, x, y) - .0028
    add('gold', inlay([[-width, top], [-width * .77, top - span * .29],
      [-width * .14, top - span * .41], [width * .49, top - span * .53],
      [width * .7, bottom]], .0027, surface))
    add('gold', inlay([[width, top], [width * .78, top - span * .28],
      [width * .10, top - span * .445], [-width * .58, top - span * .61],
      [-width * .72, bottom]], .0027, surface))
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
  if (level !== 0) {
    add('metal', loft([boot[0], [REY_SCULPT_SOLE_Y, .066, .107, -.04],
      boot[4], boot[9], boot[11]], level === 1 ? 8 : 4, undefined, .73))
    return
  }
  add('metal', loft(boot.slice(3), 12, undefined, .73))
  add('tread', loft(boot.slice(0, 4), 12, angle => .0025 * Math.cos(6 * angle), .73))
  add('amber', loft([[-.086, .0675, .1056, -.04], [-.081, .068, .107, -.04],
    [-.077, .0665, .105, -.04]], 12, undefined, .73))
  for (const y of [.055, .114]) {
    add('ceramic', loft([[y - .016, .061, .065, .002], [y - .011, .067, .071, .002],
      [y + .011, .067, .071, .002], [y + .016, .062, .065, .002]], 8))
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
