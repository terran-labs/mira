import { heldDigit } from './launcher'
import { carveSockets, type ReyEyes } from './eyes'
import * as T from 'three/webgpu'
import { frontOf, frontPatch, inlay, loft, oval, piping, plate, plateDepth, splitPlate, type Point, type Section } from './sculptGeometry'

export type SculptLevel = 0 | 1 | 2
export type Surface = 'ceramic' | 'enamel' | 'suit' | 'shell' | 'metal' | 'tread' | 'gold' | 'amber'
  | 'core' | 'cyan' | 'skin' | 'mouth' | 'sclera' | 'iris' | 'irisRim' | 'pupil' | 'jawBlend' | 'jaw'
export type AddForm = (surface: Surface, geometry: T.BufferGeometry, localFrame?: T.Matrix4,
  shade?: (vertex: number) => Surface, held?: T.BufferGeometry) => void

/** The tread plane in ankle space. The ankle pivot remains at the original rig position. */
export const REY_SCULPT_SOLE_Y = -.109
export const REY_SCULPT_SOLE_Z = -.039

const chest: readonly Section[] = [
  [-.06, 0, 0], [-.02, .145, .103], [.06, .146, .104, .006],
  [.15, .156, .115, .005], [.25, .185, .138, .004], [.34, .208, .145, .006],
  [.404, .211, .128, .009], [.445, .157, .109, .009], [.48, .098, .079, .005], [.49, 0, 0],
]

const skull: readonly Section[] = [
  // The back of the neck rises as Rey dips his chin to check his wrist.
  // End both rings inside the collar even at the bottom of that nod.
  [-.083, 0, 0], [-.072, .068, .066, .001], [.027, .071, .067, .003],
  // Keep the muzzle depths and orbit centres. The posterior radius no
  // longer inherits the step from the jaw to the recessed eye sockets.
  [.074, .070, .072, .011], [.107, .081, .087, .009], [.134, .104, .113, -.008],
  [.153, .126, .144, -.021], [.179, .143, .158, -.032], [.20, .151, .161, -.035],
  [.218, .155, .150, -.027], [.238, .157, .130, -.015], [.262, .153, .114, .002],
  [.285, .140, .105, .006], [.306, .118, .093, .009], [.323, .085, .072, .013],
  [.334, .047, .042, .018], [.338, 0, 0, .019],
]

/** Split the return from the face. Only the chamfer catches the metal highlight. */
function armor(add: AddForm, outline: [number, number][], surface: (x: number, y: number) => number,
  lift: number, color: Surface = 'ceramic', edge: Surface = 'metal', bevel = .86) {
  const face = plate(outline, surface, lift, bevel)
  add(edge, splitPlate(face))
  add(color, face)
  return face
}

export function pelvisForms(add: AddForm, level: SculptLevel): void {
  // The hip sockets disappear under the thigh roots. Keep the centre
  // short and dark so the eye follows the two legs up to the belt.
  const hip: Section[] = [
    [-.119, 0, 0, .016], [-.095, .096, .079, .018], [-.052, .152, .106, .011],
    [.008, .173, .115, .004], [.059, .163, .108], [.091, 0, 0],
  ]
  add('suit', loft(hip, level === 0 ? 14 : level === 1 ? 8 : 4))
  if (level === 2) return
  const belt: Section[] = [[.003, .166, .111], [.012, .18, .123], [.061, .175, .118], [.071, .16, .106]]
  add('metal', loft(belt, level === 0 ? 16 : 8, undefined, .84))
  if (level !== 0) return
  const front = (x: number) => -.128 + 1.52 * x * x
  armor(add, [[-.047, .066], [.047, .066], [.057, .043], [.038, .009], [0, .001],
    [-.038, .009], [-.057, .043]], front, .009, 'suit', 'gold')
  add('core', frontPatch([0, .036], [[.017, .017, .013], [0, 0, .014]], front, 6, Math.PI / 6))
  for (const side of [-1, 1]) {
    // Belt cartridges cant around the obliques and leave the hip crease free.
    const pouch = loft([[-.002, .03, .014], [.006, .041, .024], [.055, .041, .024],
      [.064, .034, .018], [.065, 0, 0]], 8, undefined, .52)
    add('suit', pouch.rotateY(-side * .54).translate(.112 * side, 0, -.096))
    add('gold', inlay([[side * .088, .043], [side * .111, .043], [side * .134, .043]],
      .009, x => -.128 + (Math.abs(x) - .112) * .6))
  }
  // Flat magnetic shoe on the right hip. Its outer face meets the stowed receiver.
  add('suit', loft([[.004, .02, .03], [.014, .031, .049], [.061, .031, .049],
    [.073, .022, .032], [.072, 0, 0]], 8, undefined, .6).translate(.171, 0, -.009))
}

export function torsoForms(add: AddForm, level: SculptLevel): void {
  const profile = level === 0 ? chest
    : level === 1 ? chest.filter((_, i) => i !== 1 && i !== 4 && i !== 8)
      : [chest[0], chest[2], chest[5], chest[7], chest[9]]
  // Carry the graphite gusset around the flanks. The two returns meet
  // on one chest section, with no doubled surface under the arm.
  if (level === 0) {
    add('suit', loft(profile.slice(0, 5), 16))
    add('shell', loft(profile.slice(4), 16))
  } else add(level === 2 ? 'ceramic' : 'shell', loft(profile, level === 1 ? 10 : 4))
  if (level === 2) return

  const start = level === 0 ? 16 : 10
  // Ring includes the inward return at the top, where the gecko neck enters.
  const collar: readonly Section[] = [
    [.435, .126, .119, .005], [.451, .12, .114, .005], [.477, .115, .109, .005],
    [.501, .112, .105, .005], [.504, .103, .095, .005],
  ]
  add('enamel', loft(collar, start))
  add('cyan', loft([[.497, .112, .105, .005], [.505, .114, .108, .005],
    [.511, .109, .103, .005], [.508, .101, .095, .005]], start))

  const chestFront = (x: number, y: number) => frontOf(profile, x, y)
  const seat = (x: number, y: number) => chestFront(x, y) + .001
  // Packing transforms each mesh into the skeleton's bind pose in place.
  // Keep faces in torso space until every light has sampled its triangles.
  const faces: T.BufferGeometry[] = []
  const panel = (points: [number, number][], lift: number, bevel = .93) => {
    const face = plate(points, seat, lift, bevel)
    add('gold', splitPlate(face))
    faces.push(face)
    return face
  }
  type Path = [number, number][]
  const trace = (surface: Surface, path: Path, width: number, under: (x: number, y: number) => number) =>
    add(surface, inlay(path, width, under))
  const inset = (face: T.BufferGeometry) => (x: number, y: number) =>
    (plateDepth(face, x, y) ?? chestFront(x, y)) - .0022

  // A raised ivory socket with a narrow gold reveal and a light set
  // down inside the bevel. The amber glass recedes toward the centre.
  const hex = (surface: Surface, rings: readonly (readonly [number, number, number])[]) =>
    add(surface, frontPatch([0, .366], rings, chestFront, 6, Math.PI / 6))
  hex('gold', [[.064, .064, .002], [.061, .061, .016]])
  hex('enamel', [[.061, .061, .016], [.052, .052, .020]])
  hex('gold', [[.052, .052, .020], [.048, .048, .016]])
  hex('amber', [[.048, .048, .016], [.038, .038, .016]])
  hex('core', [[.038, .038, .016], [0, 0, .011]])

  // The collar step continues through the central keystone into the lens.
  panel([[-.092, .446], [.092, .446], [.075, .413], [.036, .402],
    [0, .422], [-.036, .402], [-.075, .413]], .012)
  const collarFront = (x: number, y: number) => frontOf(collar, x, y) - .002
  trace('gold', [[-.099, .487], [-.089, .486], [-.074, .485], [-.052, .484], [-.040, .474],
    [-.02, .473], [0, .473], [.02, .473], [.040, .474], [.052, .484], [.074, .485],
    [.089, .486], [.099, .487]], .004, collarFront)
  const keel = panel([[-.03, .318], [0, .302], [.03, .318], [.023, .259], [-.023, .259]], .014)
  for (const side of [-1, 1]) {
    const mirror = (path: Path): Path => side === 1 ? path
      : path.map(([x, y]): [number, number] => [-x, y]).reverse()
    trace('amber', mirror([[.098, .473], [.081, .468], [.071, .464], [.065, .447]]), .0065, collarFront)
    trace('amber', mirror([[.016, .285], [.015, .278], [.014, .267]]), .0048, inset(keel))
    panel(mirror([[.064, .439], [.1, .448], [.149, .434], [.185, .401],
      [.129, .397], [.058, .394], [.046, .403]]), .015)
    const breast = panel(mirror([[.057, .392], [.139, .395], [.179, .386], [.194, .353],
      [.18, .314], [.126, .274], [.053, .243], [.026, .259], [.031, .313],
      [.057, .334]]), .019, .94)
    const lower = panel(mirror([[.057, .242], [.128, .272], [.18, .312],
      [.165, .256], [.128, .211]]), .013)
    const front = inset(breast)
    // The hot center of each strip follows a wider amber channel.
    const upper = mirror([[.17, .367], [.16, .364], [.15, .361], [.128, .355], [.107, .349], [.104, .339]])
    const arc = mirror([[.169, .336], [.159, .332], [.147, .328], [.139, .324], [.127, .302],
      [.112, .289], [.097, .279], [.088, .277]])
    for (const path of [upper, arc]) {
      trace('core', path, .012, front)
      trace('amber', path, .0068, (x, y) => front(x, y) - .0014)
    }
    trace('cyan', mirror([[.104, .339], [.103, .333], [.102, .325]]), .008, front)
    trace('cyan', mirror([[.158, .275], [.151, .271], [.145, .269]]), .006, inset(lower))
    if (level === 0) {
      add('gold', frontPatch([side * .119, .420], [[.017, .016, .012], [.013, .012, .021], [0, 0, .019]],
        chestFront, 6, Math.PI / 6))
      // Side ribs turn onto the oblique and taper into the belt line.
      for (let i = 0; i < 3; i++) {
        const y = .206 - i * .060, w = .135 - .008 * i
        armor(add, mirror([[w, y], [w + .029, y + .022], [w + .023, y - .032],
          [w - .018, y - .056]]), seat, .012, 'shell')
      }
    }
  }
  // The first flex plate slots between the turned lower breastplate edges.
  const bridge = panel([[-.128, .208], [-.026, .256], [.026, .256], [.128, .208],
    [.108, .188], [0, .176], [-.108, .188]], .015)
  for (const side of [-1, 1]) {
    trace('cyan', [[side * .079, .217], [side * .072, .22], [side * .064, .222]], .005, inset(bridge))
  }
  for (const face of faces) add('enamel', face)
  if (level === 1) return
  // The shallow back housing fits in the space under the pinned linen yoke.
  add('shell', loft([[.18, .066, .024], [.209, .095, .042], [.368, .104, .047],
    [.412, .078, .032], [.424, 0, 0]], 8, undefined, .52).translate(0, 0, .128))
  for (let i = 1; i < 3; i++) {
    const y = .244 - i * .073, w = .126 - .010 * i
    armor(add, [[-w, y + .001], [0, y + .019], [w, y + .001], [.88 * w, y - .039],
      [.52 * w, y - .054], [0, y - .065], [-.52 * w, y - .054], [-.88 * w, y - .039]],
    seat, .013, 'ceramic', 'metal', .9)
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
  return .0012 * cell * mask * T.MathUtils.smoothstep(-Math.sin(angle), -.12, .55)
}

/** Shade the existing skin vertices at build time, with no added surface thickness. */
function shadeSkin(add: AddForm, profile: readonly Section[], near: boolean): void {
  const sides = near ? 28 : 12
  const geometry = loft(profile, sides, near ? scales : undefined)
  const { position, normal } = geometry.attributes
  // One parabola in sqrt(height below the crown) has a horizontal
  // tangent at the pole and just one maximum behind the eyes.
  for (let i = 0; i < position.count; i++) {
    const y = position.getY(i)
    const back = Math.sin(i % sides * 2 * Math.PI / sides)
    if (back <= 0 || y < .027 || y > .3379) continue
    const u = Math.sqrt(Math.max(0, (.338 - y) / .119))
    const crown = .019 + .107 * u * (2 - u)
    const neck = .070 + .08 * (y - .027)
    const depth = T.MathUtils.lerp(neck, crown, T.MathUtils.smoothstep(y, .027, .117))
    const [, , rz, z = 0] = profile[Math.floor(i / sides)]
    position.setZ(i, position.getZ(i) + (depth - (z + rz)) * back ** 2)
  }
  geometry.computeVertexNormals()
  for (let i = position.count - sides; i < position.count; i++) normal.setXYZ(i, 0, 1, 0)
  if (near) carveSockets(geometry)
  const n = new T.Vector3()
  for (let i = 0; near && i < position.count; i++) {
    const theta = (i % sides) * 2 * Math.PI / sides
    const y = position.getY(i)
    const front = -Math.sin(theta)
    const cheeks = T.MathUtils.smoothstep(front, 0, .32) * (1 - T.MathUtils.smoothstep(front, .34, .90) * T.MathUtils.smoothstep(y, .14, .20))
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

export function headForms(add: AddForm, level: SculptLevel, eyes?: ReyEyes): void {
  if (level === 2) {
    add('skin', loft([skull[0], skull[2], skull[4], skull[7], skull[11], skull[13], skull[16]], 6))
    return
  }
  const dense = skull.flatMap((section, i) => {
    if (i === 15) return [[.3295, .067, .057, .016] as Section, section]
    if (i === 16) return [[.337, .024, .021, .019] as Section, section]
    if (i === 3 || i === 4 || (i >= 7 && i <= 13)) return [interpolateHead(skull[i - 1], section, .5), section]
    return [section]
  })
  const medium = [skull[0], skull[2], skull[4], skull[6], skull[8], skull[10], skull[12], skull[14], skull[16]]
  shadeSkin(add, level === 0 ? dense : medium, level === 0)
  const smile = [[-.118, .188], [-.086, .175], [-.044, .167], [0, .166],
    [.044, .167], [.086, .175], [.118, .188]] as const
  const profile = level === 0 ? skull : medium
  add('mouth', piping(smile.map(([x, y]): Point => [x, y, frontOf(profile, x, y) - .0017]),
    level === 0 ? .0029 : .004, 4, level === 0 ? 16 : 6))

  for (const side of [-1, 1]) {
    if (eyes) {
      eyes.build(add, side)
      const nx = side * .043, ny = .216
      add('mouth', oval([nx, ny, frontOf(skull, nx, ny)], [.007, .0048, .0035], 8, 5, -side * .49))
      continue
    }
    const sides = 10
    const center = [side * .083, .264] as const
    const face = (x: number, y: number) => frontOf(profile, x, y)
    const eyeBand = (rings: readonly (readonly [number, number, number])[]) =>
      frontPatch(center, rings, face, sides)
    // Contiguous bands share the face curvature. A shallow roll of skin wraps the sclera.
    const lid = eyeBand([[.050, .053, 0], [.047, .050, .007], [.042, .044, .004]])
    add('skin', lid)
    add('sclera', eyeBand([[.042, .044, .004], [.030, .035, .0055]]))
    add('irisRim', eyeBand([[.030, .035, .0055], [.027, .032, .006]]))
    const irisShade = (i: number): Surface =>
      i < sides || Math.sin((i % sides) * 2 * Math.PI / sides) > .70 ? 'irisRim' : 'iris'
    add('iris', eyeBand([[.027, .032, .006], [.015, .021, .007]]), undefined, irisShade)
    add('pupil', eyeBand([[.015, .021, .007], [0, 0, .007]]))
    add('sclera', frontPatch([center[0] - .007, center[1] + .013],
      [[.0065, .007, .008], [0, 0, .0085]], face, 6))
  }
}

const thigh: readonly Section[] = [
  [-.438, 0, 0], [-.393, .061, .064, -.003], [-.326, .069, .070, -.007],
  [-.229, .082, .087, -.006], [-.129, .094, .098], [-.058, .096, .096, .003],
  [.018, .085, .081], [.075, 0, 0],
]
// Both materials end on this same loop. No buried shin or flat lid across the opening.
const cuff = [.139, .059, .061, .010] as const
const shinAboveCuff: readonly Section[] = [
  [-.173, .070, .075, .014], [-.109, .078, .082, .012], [-.060, .073, .076, .006],
  [-.038, .063, .069], [.008, .062, .063, -.006], [.056, 0, 0],
]
const upperArm: readonly Section[] = [
  [-.287, 0, 0], [-.256, .042, .044], [-.198, .052, .054, -.004],
  [-.103, .061, .059, -.004], [-.034, .068, .070], [.027, .058, .054], [.066, 0, 0],
]
const forearm: readonly Section[] = [
  [-.24, .026, .025], [-.22, .035, .033], [-.153, .046, .048],
  [-.079, .057, .055, -.004], [-.012, .046, .046], [.035, 0, 0],
]
const boot: readonly Section[] = [
  [REY_SCULPT_SOLE_Y, 0, 0, REY_SCULPT_SOLE_Z], [REY_SCULPT_SOLE_Y, .057, .101, -.04],
  [-.101, .066, .107, -.04], [-.085, .067, .105, -.04], [-.062, .062, .101, -.041],
  [-.037, .059, .088, -.032], [-.013, .064, .071, -.01], [.028, .061, .063, .001],
  [.076, .064, .066, .002], [.121, .066, .069, .005], [.130, .064, .066, .008],
  [.136, .060, .062, .010], cuff,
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
  const sides = limbSides(level)
  if (!near) {
    const form = loft([source[0], source[1], middle, source[source.length - 1]], sides)
    if (limb === 'shin') cuffNormals(form, sides, 0)
    add('shell', form)
    return
  }
  // Cut the pressure layer at the ends of each rigid guard. Share the
  // exact boundary loops so the lining cannot pierce a curved shell.
  const front = (x: number, y: number) => frontOf(source, x, y)
  const shroud = (lower: readonly Section[], shell: Section[], upper: readonly Section[], material: Surface = 'shell') => {
    const count = limb === 'shin' ? sides : 10
    const base = loft([...lower, shell[0]], count)
    if (limb === 'shin') cuffNormals(base, count, 0)
    add('suit', base)
    add(material, loft(shell, count))
    if (upper.length) add('suit', loft([shell[shell.length - 1], ...upper], count))
  }
  if (limb === 'shin') {
    shroud([source[0]], [[-.213, .061, .064, .01], [-.201, .068, .071, .012],
      [-.108, .082, .088, .012], [-.067, .079, .082, .006], [-.054, .069, .071, .005]], source.slice(4))
    armor(add, [[-.060, -.056], [0, -.078], [.060, -.056], [.066, -.113], [.044, -.191],
      [0, -.213], [-.044, -.191], [-.066, -.113]], front, .016)
    // The patella rides the tibia so it never swings off the knee pivot.
    armor(add, [[-.062, .025], [-.041, .056], [.041, .056], [.062, .025], [.057, -.031],
      [0, -.067], [-.057, -.031]], (x, y) => -.071 + 6.3 * x * x + 4.6 * y * y, .02, 'ceramic', 'gold')
    add('metal', inlay([[-.033, -.013], [0, -.031], [.033, -.013]], .011,
      (x, y) => -.097 + 6.3 * x * x + 4.6 * y * y))
    return
  }
  if (limb === 'thigh') {
    shroud(source.slice(0, 3), [[-.308, .069, .072, -.006], [-.284, .079, .084, -.006], [-.135, .098, .102],
      [-.099, .098, .101], [-.077, .093, .093]], source.slice(5))
  } else if (limb === 'upperArm') {
    shroud(source.slice(0, 4), [[-.094, .060, .058], [-.075, .074, .074], [-.025, .081, .082],
      [.023, .073, .071], [.052, .048, .048], [.068, 0, 0]], [], 'ceramic')
  } else {
    shroud([[-.262, 0, 0], [-.253, .021, .021], [-.241, .032, .032]],
      [[-.218, .036, .034], [-.193, .046, .046], [-.073, .061, .060, -.004],
        [-.048, .057, .053, -.003], [-.041, .048, .048]], source.slice(4))
  }
  const [top, bottom, width] = limb === 'thigh' ? [-.064, -.325, .083]
    : limb === 'upperArm' ? [-.079, -.222, .048] : [-.033, -.208, .047]
  const h = top - bottom
  const guard = armor(add, [[-width * .63, top], [width * .63, top], [width, top - h * .21],
    [width * .87, top - h * .65], [width * .52, bottom + h * .08], [0, bottom],
    [-width * .52, bottom + h * .08], [-width * .87, top - h * .65], [-width, top - h * .21]],
  front, .016, 'ceramic', 'metal', .89)
  const inset = (x: number, y: number) => (plateDepth(guard, x, y) ?? front(x, y) - .016) - .0015
  add(limb === 'forearm' ? 'cyan' : 'gold', inlay([[-.56 * width, top - .22 * h],
    [0, top - .30 * h], [.56 * width, top - .22 * h]], .008, inset))
}

export function bootForms(add: AddForm, level: SculptLevel, side: number): void {
  // Keep the squared toe and tread, then round the shaft to match the shin exactly.
  const sides = limbSides(level)
  const foot: readonly Section[] = level === 0 ? [boot[3], boot[5], boot[6]]
    : [boot[0], [REY_SCULPT_SOLE_Y, .066, .107, -.04], boot[4]]
  const shaft = level === 0 ? [boot[7], boot[8], boot[9], cuff] : [boot[7], boot[9], cuff]
  const shell = loft([...foot, ...shaft], sides)
  const toe = loft(foot, sides, undefined, .73)
  shell.attributes.position.array.set(toe.attributes.position.array)
  toe.dispose()
  shell.computeVertexNormals()
  cuffNormals(shell, sides, shell.attributes.position.count - sides)
  add('metal', shell)
  if (level !== 0) return
  // Recess the outsole between the lugs. Keep the centre pivot at sole height.
  add('tread', loft([boot[0], [-.103, .060, .103, -.04], boot[2], boot[3]],
    12, angle => .0025 * Math.cos(6 * angle), .73))
  add('core', loft([[-.086, .0675, .1056, -.04], [-.081, .068, .107, -.04],
    [-.077, .0665, .105, -.04]], 12, undefined, .73))
  add('ceramic', loft([[.044, .061, .064, .002], [.054, .071, .074, .002],
    [.105, .072, .076, .004], [.118, .063, .066, .005]], 12))
  add('suit', loft([[.074, .072, .076, .003], [.086, .073, .077, .003]], 12))
  const hinge = frontPatch([0, .079], [[.026, .026, 0], [.021, .021, .008], [0, 0, .008]],
    () => -.071, 8).rotateY(-side * Math.PI / 2)
  add('gold', hinge)
  // A squared toe cap follows the boot's superellipse around the sides.
  const cap = loft([[-.079, .067, .106, -.04], [-.064, .068, .106, -.041],
    [-.047, .063, .098, -.035], [-.034, .056, .084, -.032]], sides, undefined, .73)
  add('ceramic', cap)
  // Transverse lugs share the planted sole plane, including the heel.
  for (const z of [-.109, -.070, -.031, .009, .044]) {
    add('tread', new T.BoxGeometry(z < -.10 || z > .02 ? .093 : .126, .012, .022)
      .translate(0, REY_SCULPT_SOLE_Y + .006, z))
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
  const rim: Section = [.224, .036, .032, .337]
  add('ceramic', loft([[.06, 0, 0, .02], [.115, .070, .062, .043], [.16, .055, .05, .189], rim], 5)
    .rotateX(Math.PI / 2))
  add('skin', loft([rim, [.326, .018, .016, .483], [.455, 0, 0, .565]], 5).rotateX(Math.PI / 2))
}

export function farBoard(add: AddForm): void {
  add('cyan', loft([[-.86, 0, 0, -.085], [-.785, .155, .017, -.069], [-.59, .234, .018, -.012],
    [0, .206, .018], [.59, .234, .018, -.012], [.785, .155, .017, -.069], [.86, 0, 0, -.085]], 4)
    .rotateX(Math.PI / 2))
}

export function handForms(add: AddForm, level: SculptLevel, side: number): void {
  const near = level === 0
  if (level === 2) return
  add('suit', oval([0, -.263, -.003], [.043, .039, .026], near ? 10 : 6, near ? 5 : 3))
  if (!near) {
    const grip = side > 0 ? oval([0, -.302, -.040], [.043, .021, .035], 6, 3) : undefined
    add('skin', oval([0, -.312, -.006], [.041, .031, .017], 6, 3),
      new T.Matrix4().makeTranslation(0, -.278, -.005), undefined, grip)
    return
  }
  add('shell', frontPatch([0, -.265], [[.029, .024, 0], [.025, .020, .004], [0, 0, .005]],
    (x, y) => -.023 + 8 * x * x + 10 * (y + .263) ** 2, 8).rotateY(Math.PI))
  add('ceramic', loft([[-.246, .028, .027], [-.246, .035, .034], [-.24, .042, .041],
    [-.218, .044, .043], [-.210, .039, .038]], 12))
  // Fingerless pressure glove with an opposing thumb. The thumb passes
  // behind the grip and meets the far side of the index pad.
  const thumb = loft([[-.057, 0, 0], [-.052, .010, .010], [-.035, .014, .013],
    [-.015, .015, .014], [.003, 0, 0]], 7)
  const held = side > 0 ? thumb.clone().rotateX(1.21).rotateZ(-.24).translate(.026, -.251, -.010) : undefined
  add('skin', thumb.rotateZ(.58 * side).rotateX(.48).translate(.026 * side, -.25, -.011),
    new T.Matrix4().makeTranslation(.026 * side, -.25, -.011), undefined, held)
  // Three matching fingers rotate out from evenly spaced knuckles.
  for (const finger of [-1, 0, 1]) {
    const frame = new T.Matrix4().makeRotationZ(finger * .33).setPosition(finger * .026, -.278, -.005)
    const digit = loft([[-.069, 0, 0], [-.064, .012, .010, -.008], [-.054, .015, .012, -.006],
      [-.041, .014, .013, -.003], [-.021, .013, .013], [-.004, .015, .013], [.006, .010, .009], [.01, 0, 0]], 8)
      .rotateZ(finger * .33).translate(finger * .026, -.278, -.005)
    add('skin', digit, frame, undefined, side > 0 ? heldDigit(digit, finger) : undefined)
  }
}
