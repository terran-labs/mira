/** Glacial polar bears (#1012, #1065). One standing skin from rump to muzzle and down to four soles. */
import * as THREE from 'three/webgpu'
import type { Gaze } from '../gaze'
import type { CreatureMember, LegSpec } from '../plan'
import type { CreatureGround, CreaturePose } from '../pose'
import { padTurn, solveLimb, type CreatureRig } from '../rig'
import { Chain, mouthToGround, placeOf } from '../chain'
import { color, mix, Sculpt, sides, smooth, type Coat, type Socket } from '../worldFauna/sculpt'
import { groom, type Groom } from '../worldFauna/groom'
import { fixed, strand, type Hold } from '../worldFauna/skin'
import { polarBearSkeleton, type BearSkeleton } from './polarBearSkeleton'

export type BearKind = 'mother' | 'cub' | 'lone'

/** What a bear is doing this frame. Every value is eased here as well, so nothing snaps. */
export interface BearLook {
  /** Nose down, sniffing the snow, 0 to 1. */
  feed: number
  /** Head up, looking about or at a visitor, 0 to 1. Calm attention: there is no startled pose. */
  alert: number
  /** Where the attentive head turns, radians from straight ahead. */
  turn: number
  gaze?: Gaze
  /** Lying easy, chin toward its paws, 0 to 1. */
  rest: number
  /** How fast it is going against its cruise, 0 to 1, and strides walked. */
  pace: number
  stride: number
  /** A cub's wrestling bounce and head tilt, 0 to 1. A grown bear only joins in gently. */
  play: number
  /** On its haunches, fore paws on the ground, 0 to 1. */
  sit: number
  /** On its back, wriggling in the snow with its paws in the air, 0 to 1. */
  roll: number
  /** Lying flat with its nose at an ice hole: long stillness and an occasional slow paw dip, 0 to 1. */
  fish: number
  /** Flat on its belly with its legs trailing, 0 to 1. */
  slide: number
  /** An occasional study of the right forepaw. */
  inspect?: number
}

interface Build {
  cub: boolean
  /** Barrel and neck thickness, neck length, and head size against the classic adult. */
  girth: number; neck: number; neckGirth: number; head: number
  /** Muzzle length: a short one is also blunter. */
  muzzle: number
  /** Paw, ear and leg thickness against the classic adult. */
  paw: number; ear: number; leg: number
  /** How long the coat hangs, and how much longer again at the throat. */
  shag: number; ruff: number
  /** Sunlit coat, the shaded coat underneath, the pale back, and the deepest shade between the legs. */
  coat: THREE.Color; shade: THREE.Color; light: THREE.Color; deep: THREE.Color
  /** How far the short fur of the muzzle lets the dark skin show, 0 to 1. */
  mask: number
}

// Cream and ivory, never white: under a bright sky a white coat loses its shape at a few metres.
// The shade under the belly and inside the legs is painted, because sky light fills in most of
// what real shadow there is.
const LOOKS = [
  // 0: true ivory, classic proportions.
  { girth: 1, neck: 1, neckGirth: 1, head: 1, muzzle: 1, paw: 1, ear: 1, leg: 1, shag: 1, ruff: 1, coat: 0xe9dfc4, shade: 0xb6a888, light: 0xf4eddb, mask: .2 },
  // 1: rounder, with a shorter muzzle, bigger paws and a fuller ruff.
  { girth: 1.08, neck: .9, neckGirth: 1.12, head: 1.05, muzzle: .84, paw: 1.16, ear: 1.1, leg: 1.08, shag: 1.25, ruff: 1.7, coat: 0xede5cf, shade: 0xbcb096, light: 0xf6f0e0, mask: .12 },
  // 2: leaner and longer in the neck, with a yellower coat and a darker muzzle.
  { girth: .92, neck: 1.22, neckGirth: .9, head: .97, muzzle: 1.1, paw: .95, ear: .95, leg: .94, shag: .8, ruff: .7, coat: 0xe4d19d, shade: 0xae9862, light: 0xf0e3bb, mask: .45 },
] as const

export const BEAR_LOOK_COUNT = LOOKS.length

const skin = color(0x191615), umber = color(0x6f6450)
const muzzleSkin = color(0x86776a), earSkin = color(0x6b5a50)

function buildOf(kind: BearKind, variant: number): Build {
  const index = Number.isFinite(variant) ? ((Math.floor(variant) % BEAR_LOOK_COUNT) + BEAR_LOOK_COUNT) % BEAR_LOOK_COUNT : 0
  const look = LOOKS[index]
  const cub = kind === 'cub', lone = kind === 'lone'
  const shade = color(look.shade)
  return {
    cub,
    // A cub is round in the belly, short in the neck and muzzle, and large in the head, ears and
    // paws. A lone bear is a big male: thicker through the neck and chest.
    girth: look.girth * (lone ? 1.035 : 1),
    neck: look.neck * (cub ? .73 : 1.18),
    neckGirth: look.neckGirth * (cub ? 1.05 : lone ? 1.07 : 1),
    head: look.head * (cub ? 1.16 : lone ? 1.03 : 1),
    muzzle: look.muzzle * (cub ? .66 : 1),
    paw: look.paw * (cub ? .94 : 1),
    ear: look.ear * (cub ? 1.12 : 1),
    leg: look.leg * (cub ? .91 : 1),
    shag: look.shag * (cub ? 1.3 : 1),
    ruff: look.ruff,
    coat: color(look.coat), shade, light: color(look.light), deep: mix(shade, umber, .55),
    mask: look.mask * (cub ? .6 : 1),
  }
}

export function bearLookAtRest(): BearLook {
  return { feed: 0, alert: 0, turn: 0, rest: 0, pace: 0, stride: 0, play: 0, sit: 0, roll: 0, fish: 0, slide: 0 }
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z)
const position = (bone: THREE.Object3D, root: THREE.Group) => {
  const point = V()
  placeOf(bone, root, point)
  return point
}

// From the rump to the brisket. Each station gives x, lower outline, upper outline and half beam.
// The short low belly and almost uninterrupted round back of the young are their own profile.
const adultBody = [
  [-.99, .79, .92, .055], [-.96, .68, 1.034, .159], [-.89, .58, 1.141, .24],
  [-.78, .525, 1.222, .307], [-.65, .49, 1.274, .347], [-.53, .474, 1.293, .354],
  [-.41, .455, 1.278, .348], [-.29, .43, 1.251, .338], [-.17, .411, 1.227, .328],
  [-.02, .394, 1.212, .327], [.14, .394, 1.216, .334], [.26, .4, 1.247, .348],
  [.37, .417, 1.271, .357], [.47, .445, 1.273, .351], [.555, .49, 1.252, .323],
]
const cubBody = [
  [-.88, .69, .80, .054], [-.85, .56, .92, .159], [-.79, .464, 1.002, .234],
  [-.69, .404, 1.071, .297], [-.57, .364, 1.102, .338], [-.46, .351, 1.116, .345],
  [-.35, .329, 1.105, .34], [-.24, .31, 1.081, .333], [-.13, .286, 1.066, .332],
  [.005, .272, 1.052, .335], [.115, .273, 1.058, .339], [.205, .284, 1.08, .341],
  [.295, .31, 1.097, .338], [.39, .356, 1.092, .313], [.456, .406, 1.067, .28],
]

/** Short blunt muzzle in the young. Use the same landmarks for the coat, nose, mouth and sniff target. */
const bridge = (x: number, b: Build) => x + Math.max(0, x - .126) * (b.muzzle - 1)

function outline(b: Build, poll: THREE.Vector3) {
  const { cub, girth, head, neckGirth, ruff } = b
  const body = (cub ? cubBody : adultBody).map(([x, low, high, width]) =>
    [x, (low + high) / 2, 0, (high - low) * .5 * girth, width * girth])
  const last = body[body.length - 1][0]
  // The top of the neck slopes away from the shoulder. The throat hangs clear of the chin.
  for (const [t, dy, h, w] of [[.17, -.017, .337, .275], [.39, .001, .298, .247],
    [.61, .01, .256, .219], [.82, .01, .213, .192]]) {
    const r = THREE.MathUtils.lerp(neckGirth * (cub ? .83 : 1), head, t * t)
    const slope = cub ? 0 : .053 * (1 - t) ** 2
    body.push([last + (poll.x - last) * t, poll.y + dy - slope, 0, h * r + .018 * (ruff - 1), w * r])
  }
  for (const [x, y, h, w] of [[-.019, .002, .179, .181], [.026, -.004, .176, .183],
    [.078, -.01, .17, .172], [.117, -.016, .157, .153], [.15, -.02, .138, .127],
    [.18, -.026, .119, .111], [.221, -.033, .11, .103], [.266, -.046, .098, .098],
    [.305, -.055, .087, .086], [.324, -.062, .069, .074], [.336, -.066, .05, .052]]) {
    const brow = cub ? .009 * (1 - smooth(x, .09, .22)) : 0
    body.push([poll.x + head * bridge(x, b), poll.y + head * (y + brow), 0, head * (h + brow * .55), head * w])
  }
  return body
}

// Use one weight field across the open flank and the top of each leg. Even
// the uppermost leg ring still belongs partly to the belly and shoulder.
function bearSkin(root: THREE.Group, spine: Hold, limbs: BearSkeleton['limbs'], legs: readonly LegSpec[]) {
  const down = V(0, -1)
  const supports = limbs.map(({ blade, upper, lower, cannon, foot }, i) => {
    const { hipX, hipY, footX, ankle, fore } = legs[i]
    const elbow = position(lower, root), wrist = position(cannon, root)
    const hold = strand(root, spine, [
      ...(blade ? [{ bone: blade, at: V(hipX, hipY + .08), way: down, soft: .22 }] : []),
      { bone: upper, at: V(hipX, hipY - .068), way: down, soft: .21 },
      { bone: lower, at: elbow, way: down, soft: .17 },
      { bone: cannon, at: wrist, way: down, soft: .096 },
      { bone: foot, at: V(footX, ankle + .021), way: down, soft: .069 },
    ])
    return { hold, elbow, wrist, foot, x: hipX + (fore ? -.112 : .092) }
  })
  const bones = [...new Set(supports.flatMap(l => l.hold.bones))]
  const skinAt = (own?: typeof supports[number]): Hold => ({
    root, bones,
    weigh(p, amount, shares) {
      const leg = own ?? supports[(p.x > 0 ? 0 : 2) + (p.z > 0 ? 0 : 1)]
      const side = smooth(Math.abs(p.z), .035, .23)
      const flank = side * (1 - smooth(Math.abs(p.x - leg.x), .052, .445))
      // The belly stays with the spine. The leg takes the full load below the bend.
      const share = own ? 1 - (1 - flank) * smooth(p.y - leg.elbow.y, -.165, .027) : flank
      spine.weigh(p, amount * (1 - share), shares)
      leg.hold.weigh(p, amount * share, shares)
    },
  })
  return { back: skinAt(), legs: supports.map(l => ({ ...l, skin: skinAt(l) })) }
}

function growLeg(body: Sculpt, root: THREE.Group, b: Build, limb: ReturnType<typeof bearSkin>['legs'][number],
  spec: LegSpec, socket: Socket, mobile: boolean) {
  const { elbow, wrist, foot } = limb
  const { fore, footX: x, footZ: z, ankle } = spec
  const side = Math.sign(z)
  // Leave the flank down and out, keeping the sections level through the elbow. The lower
  // part of this same loft flares out into a long heel and a low, flat, weight-bearing pad.
  const dx = elbow.x - x, low = elbow.y - wrist.y
  const thick = b.leg * (fore ? 1 : 1.065)
  const paw = b.paw, wide = paw * (b.cub && fore ? 1.12 : 1)
  const rear = fore ? .107 : .159, toe = .226 * paw
  const row = (offset: number, y: number, a: number, w: number, outside = 1) =>
    [x + dx * offset, y - (b.cub ? .066 * smooth(y, wrist.y, elbow.y) : 0), z * outside, a * thick, w * thick]
  const pad = (y: number, heel: number, front: number, width: number) =>
    [x + .5 * (front - heel), y, z, .5 * (front + heel), width]
  // Grow the heel and both sides from the wrist. A sudden widening at the
  // ankle turned the fur upwards in a bright band, especially on the cubs.
  const instep = (y: number) => {
    const spread = 1 - smooth(y, .082, wrist.y)
    const heel = THREE.MathUtils.lerp(.11 * thick, rear * 1.04 * paw, spread)
    const width = THREE.MathUtils.lerp(.112 * thick, .146 * wide, 1 - smooth(y, .065, wrist.y))
    const front = THREE.MathUtils.lerp(.11 * thick, toe, (1 - smooth(y, .049, wrist.y)) ** 1.5)
    return pad(y, heel, front, width)
  }
  // Start just below the rim. A ring buried in the shoulder turns inward
  // when the elbow travels back, leaving a pleat under the moving blade.
  body.over(limb.skin).limb(socket, [
    row(.45, elbow.y - low * .05, .159, .134, .9),
    row(.49, elbow.y - low * .093, .158, .133, .933),
    row(.53, elbow.y - low * .136, .156, .131, .96),
    row(.56, elbow.y - low * .18, .152, .127, .98),
    row(.57, elbow.y - low * .23, .145, .121, .994),
    row(.55, elbow.y - .3 * low, .137, .117), row(.41, elbow.y - .46 * low, .124, .111),
    row(.27, elbow.y - .65 * low, .12, .113), row(.13, elbow.y - .82 * low, .115, .112),
    row(.05, wrist.y + .031, .112, .111), row(.01, wrist.y, .11, .112),
    instep(wrist.y - .038), instep(ankle + .064), instep(ankle + .03), instep(ankle + .012),
    pad(.082, rear * 1.04 * paw, toe * .933, .144 * wide), pad(.065, rear * 1.027 * paw, toe * .978, .146 * wide),
    pad(.049, rear * 1.01 * paw, toe, .146 * wide), pad(.033, rear * .96 * paw, toe, .144 * wide),
    pad(.015, rear * .83 * paw, toe * .96, .133 * wide), pad(.004, rear * .61 * paw, toe * .83, .108 * wide),
  ], (p, h, f, t) => {
    // Four shallow valleys across a continuous pad. Five crowns on the
    // front arc share their normals and hair all the way to the sole.
    const digit = Math.acos(h) * (10 / Math.PI)
    const front = (1 - smooth(digit, 4, 5)) * (1 - smooth(p.y, .069, .118))
    if (front) {
      const valley = .5 - .5 * Math.cos(Math.PI * digit)
      p.y -= .006 * valley * front * smooth(p.y, .017, .054)
      const rounding = .034 * (1 - smooth(p.y, .004, .042)) + .043 * smooth(p.y, .034, .108)
      const arc = .231 - .0023*digit*digit - .01*valley - rounding
      p.x = THREE.MathUtils.lerp(p.x, x + paw*arc, front)
      p.z = THREE.MathUtils.lerp(p.z, z + Math.sign(f)*.023*digit*wide, front)
    }
    const light = .39 + .39 * f * side + .15 * h
    const fur = mix(mix(b.shade, b.coat, light + .22), b.deep, .38 * (1 - light) + .32 * smooth(t, .84, 1))
    return mix(skin, fur, smooth(p.y, .014, .033))
  }, { rings: 10, nearRings: mobile ? 15 : 20, steps: 1, fixedUp: [1, 0, 0] })

  // Only the short tips clear the guard hairs.
  body.over(fixed(root, foot))
  for (let i = -2; i <= 2; i++) {
    const tip = x + (.226 - .0092 * i * i) * paw
    const center = z + i * .045 * wide
    body.loft([[tip - .026, .05, center, .006], [tip + .005, .036, center, .0049],
      [tip + .013, .021, center, .0011]], 0x382e29, { rings: 5, steps: 1, near: 'only' })
  }
}

// The socket follows a grid of body rings. Round its stair steps into the arm
// before growing hair. The two copies of a rim point must move together.
function softenRoots(surface: THREE.BufferGeometry, cub: boolean, level: number, mobile: boolean) {
  const { position, normal } = surface.attributes
  const index = surface.index!.array
  const id = new Int32Array(position.count).fill(-1), same = new Map<number, number>()
  const softness = new Float32Array(position.count)
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
    const height = y + (cub ? .14 : 0)
    const dx = Math.abs(Math.abs(x) - (cub ? .415 : .505))
    if (height < .36 || height > .98 || dx > .36) continue
    // Match split rims to a tenth of a millimetre, including the wrap of each ring.
    const key = (Math.round(x * 1e4) * 2e4 + Math.round(y * 1e4)) * 2e4 + Math.round(z * 1e4)
    if (!same.has(key)) same.set(key, i)
    id[i] = same.get(key)!
    softness[i] = (1 - smooth(dx, .22, .36)) * (1 - smooth(Math.abs(height - .66), .15, .3))
  }
  const sums = new Float32Array(3 * position.count), count = new Uint16Array(position.count)
  // The neighbours of a four-sided leg are a quarter turn away. Averaging
  // as far towards them as on the close skin all but closes the ring.
  // Scale the displacement with the square of the sampling density.
  const density = (level === 2 ? 4 : level === 1 ? 6 : mobile ? 8 : 11) / 11
  for (const attr of [position, position, position, normal, normal]) {
    const gain = attr === normal ? .68 : .68 * density * density
    sums.fill(0)
    count.fill(0)
    for (let k = 0; k < index.length; k++) {
      const i = id[index[k]], j = index[k % 3 === 2 ? k - 2 : k + 1]
      if (i < 0) continue
      sums[i * 3] += attr.getX(j)
      sums[i * 3 + 1] += attr.getY(j)
      sums[i * 3 + 2] += attr.getZ(j)
      count[i]++
    }
    const next = V(), before = V()
    for (let k = 0; k < id.length; k++) {
      const i = id[k]
      if (i < 0 || count[i] === 0) continue
      next.fromArray(sums, i * 3).divideScalar(count[i])
      before.fromBufferAttribute(attr as THREE.BufferAttribute, k).lerp(next, gain * softness[k])
      if (attr === normal) before.normalize()
      attr.setXYZ(k, before.x, before.y, before.z)
    }
  }
}

// The shared brush varies the whole strand from dark to light. In pale fur
// that leaves a dark dot at each root. Keep the interpolated skin colour
// through both root vertices and let only the tips catch more light.
function ivoryGroom(ctx: Coat, style: Omit<Groom, 'root' | 'tip'>) {
  const roots = new Float32Array(3 * style.hairs[ctx.mobile ? 1 : 0])
  let used = 0
  const comb = groom(ctx, {
    ...style, root: 1, tip: 1,
    lie(p, n, random, along, hair) {
      hair.shade.toArray(roots, used)
      used += 3
      return style.lie(p, n, random, along, hair)
    },
  })
  return (surface: THREE.BufferGeometry, level: number) => {
    const start = surface.attributes.position.count
    used = 0
    comb(surface, level)
    const { color, uv } = surface.attributes
    for (let i = 0; i < used; i += 3) {
      const j = start + i, r = roots[i], g = roots[i + 1], b = roots[i + 2]
      const tip = 1.04 + .1 * uv.getX(j)
      color.setXYZ(j, r, g, b)
      color.setXYZ(j + 1, r, g, b)
      color.setXYZ(j + 2, r * tip, g * tip, b * tip)
    }
  }
}

// One grain field in the bind pose. The graft duplicates rim points for the
// limb, so use their positions on both sides of it, including over the belly.
// Close spacing lets the shared fur map filter to soft ivory at walking distance.
function bearCoat(ctx: Coat, b: Build, poll: THREE.Vector3) {
  const brisket = b.cub ? .55 : .68
  const length = .064 * b.shag
  return ivoryGroom(ctx, {
    hairs: [2840, 322, 0, 0], length,
    under(p, uv, _normal, shade, level) {
      const { x, y } = p, z = Math.abs(p.z)
      const cheek = Math.max(0, x - poll.x + .02), paw = Math.max(0, .19 - y)
      const flank = Math.max(0, y - .36)
      const blade = 1 - smooth(Math.abs(x - (b.cub ? .325 : .424)), .038, .264)
      const curl = Math.sin(16 * x + 24 * y + 9 * z)
      const wave = Math.sin(51 * x - 22 * y + 27 * z + 2 * curl)
      const tuft = Math.sin(119 * x - 43 * y + 54 * z + 2.4 * wave)
      // Let the undercoat show between the locks. Keep fine, low contrast
      // strokes over the face and shorten them again over the paws.
      const down = -2.34 * y - 1.69 * x + 2.08 * z + 6 * paw - 7 * cheek
      const across = x - .31 * y - .89 * flank * flank + .49 * z + .043 * blade * flank + .019 * curl + .009 * wave
      uv.set(down + .06 * wave, 4.95 * across + .041 * tuft)
      const fur = smooth(y, .037, .21) * (1 - smooth(x, poll.x - .09, poll.x + .17))
      shade.multiplyScalar(1 + (level ? .046 : .078) * fur * (.64 * wave + .36 * tuft))
    },
    thick(p, n) {
      const face = smooth(p.x, poll.x - .065, poll.x + .08)
      if (face) {
        const x = (p.x - poll.x) / b.head, y = (p.y - poll.y) / b.head
        const eye = Math.hypot(x - .161, y - .038)
        return (1 - smooth(x, .275, .32)) * smooth(eye, .032 * eyeSize(b), .057 * eyeSize(b)) * (.46 + .49 * face)
      }
      const mask = smooth(p.y, .013, .036)
      // Spend the close coat where it breaks the outline in profile.
      const edge = smooth(Math.abs(n.z), .18, .94)
      return mask * (.08 + (1 - edge) ** 2 + 5.35 * (1 - smooth(p.y, .065, .161)))
    },
    lie(p, n, random, along, hair) {
      const crown = smooth(n.y, .36, .92)
      const head = smooth(p.x, poll.x - .215, poll.x + .15)
      const ruff = smooth(p.x, brisket - .23, brisket) * (1 - head)
      const lower = 1 - smooth(p.y, brisket - .18, brisket + .12)
      const fore = smooth(p.x, .12, .32)
      const trailing = lower * smooth(-n.x, .09, .82)
      const belly = smooth(-n.y, .27, .92)
      const rump = smooth(-p.x, .64, .93)
      const fringe = Math.max(trailing, belly, rump, .62 * ruff)
      // A shared lean over each palm-sized patch gathers adjacent tips.
      const wave = Math.sin(23 * p.x + 16 * p.y + 2 * Math.sin(11 * p.z))
      const curl = Math.sin(22 * p.z - 14 * p.y + 1.6 * wave)
      along.set(-.83 - .22 * crown + .49 * lower + .24 * wave + .14 * (random() - .5),
        -.89 - .36 * lower, .37 * crown * n.z + .28 * curl + .14 * (random() - .5))
      const blade = (1 - smooth(Math.abs(p.x - (b.cub ? .325 : .424)), .038, .264)) * (1 - lower)
      along.x += .34 * blade
      along.y -= .21 * blade
      const cuff = 1 - smooth(p.y, .125, .315)
      along.x += (1.17 * smooth(n.x, -.27, .15) + .1) * cuff
      along.z += cuff * .24 * Math.sin(64 * p.z + 23 * p.x)
      along.y -= .83 * cuff
      along.addScaledVector(n, -along.dot(n)).normalize()
      hair.spread = (ctx.mobile ? .74 : .86) * (1 - .17 * fringe)
      hair.flare = .13 * fringe
      hair.lift = (.81 + .13 * fringe) * (1 - .21 * head) * (1 - .52 * cuff)
      const fall = 1 + lower * (.12 + .21 * fore) + .16 * blade + .37 * fringe + .22 * b.ruff * ruff
      const short = (.28 + .72 * smooth(p.y, .15, .404)) * (1 - .82 * head)
      const variation = .67 + .66 * random()
      const cheeks = smooth(p.x, poll.x - .072, poll.x + .095)
      const facialHair = .012 + .019 * belly + .008 * Math.abs(n.z)
      const locks = Math.min(.134, length * fall * variation) * short * (1 - .39 * cuff)
      const fringeLength = Math.min(.028 * variation, Math.max(.006, p.y - .006))
      const guard = THREE.MathUtils.lerp(fringeLength, locks, smooth(p.y, .065, .14))
      return THREE.MathUtils.lerp(guard, facialHair * variation, cheeks)
    },
  })
}

const eyeSize = (b: Build) => b.cub ? 1.28 : 1
const eyeDepth = (b: Build) => .106 + .014 * (b.muzzle - 1)

// The front corners rise a little towards the bridge of the nose. The
// upper and lower arcs share a rim with the cheek, even during a blink.
function eyeSocket(b: Build, poll: THREE.Vector3, side: number) {
  const way = V(.54, .29, .79 * side).normalize()
  const axis = V(.84, .09, -.61 * side).projectOnPlane(way).normalize()
  const up = V().crossVectors(way, axis).multiplyScalar(side).normalize()
  const at = V(.161, .038, side * eyeDepth(b)).multiplyScalar(b.head).add(poll)
  const scale = b.head * eyeSize(b)
  return { at, way, across: .041 * scale, along: .05 * scale, up, scale, axis }
}

function growLids(body: Sculpt, root: THREE.Group, { head, lids }: BearSkeleton, socket: ReturnType<typeof eyeSocket>, b: Build) {
  const { at, way, axis, up, scale } = socket
  const delta = V()
  const eyelid: Hold = {
    root, bones: [head, lids],
    weigh(p, amount, shares) {
      delta.subVectors(p, at).divideScalar(scale)
      const height = delta.dot(up)
      const width = delta.dot(axis)
      // Close the arch in proportion to its height. Easing the outer
      // corners separately left a sliver of polished eye at each end.
      const move = Math.max(0, height / .018) * (1 - smooth(width * width + height * height, .00058, .00078))
      shares.set(lids, amount * move)
      shares.set(head, amount * (1 - move))
    },
  }
  const row = (depth: number, width: number, height: number) =>
    [...at.clone().addScaledVector(way, depth * scale).toArray(), width * scale, height * scale]
  body.over(eyelid).limb(socket, [row(.001, .034, .028), row(.009, .024, .017), row(.01, .022, .015)],
    (p, h, f, t) => {
      // Tuck the inner edge behind the cornea.
      if (t === 1) p.addScaledVector(way, -.009 * scale)
      return mix(b.coat, skin, smooth(t, .12, .82))
    }, { rings: 8, nearRings: 10, steps: 1, fixedUp: [axis.x, axis.y, axis.z] })
}

function bearBody(ctx: Coat, root: THREE.Group, bones: BearSkeleton, b: Build, legs: readonly LegSpec[]) {
  const { pelvis, loin, chest, base, middle, upper, head, tail, tip, limbs } = bones
  const poll = position(head, root)
  const forward = V(1)
  const spine = strand(root, pelvis, [
    { bone: loin, at: position(loin, root).add(V(-.13)), way: forward, soft: .315 },
    { bone: chest, at: position(chest, root).add(V(-.19)), way: forward, soft: .28 },
    { bone: base, at: position(base, root).add(V(.015)), way: V(1, .14), soft: .235 },
    { bone: middle, at: position(middle, root), way: V(1, .08), soft: .19 },
    { bone: upper, at: position(upper, root).add(V(-.014)), way: forward, soft: .165 },
    { bone: head, at: poll.clone().add(V(-.022)), way: V(1, -.08), soft: .119 },
  ])
  const hide = bearSkin(root, spine, limbs, legs)
  const body = new Sculpt(ctx, root, 'Polar bear', false, hide.back)
  const sockets = legs.map(({ hipY, hipZ, fore }, i) => {
    const s = Math.sign(hipZ)
    return { at: V(hide.legs[i].x, hipY - (b.cub ? .298 : .283), s * .238),
      way: V(0, -.77, .64 * s), along: (fore ? .238 : .234) * b.leg, across: .205 * b.leg }
  })
  const eyes = sides.map(s => eyeSocket(b, poll, s))
  body.loft(outline(b, poll), (p, h, f) => {
    const x = (p.x - poll.x) / b.head, y = (p.y - poll.y) / b.head
    const shade = 1 - smooth(h, -.95, .18)
    const ridge = mix(b.coat, b.light, .67 * smooth(h, .25, 1))
    const stain = .021 * Math.sin(p.x * 23 + p.y * 17) * Math.cos(p.z * 22)
    const flank = mix(mix(ridge, b.shade, .62 * shade + stain), b.deep, .35 * shade ** 4)
    const orbit = ((x - .159) / .055) ** 2 + ((y - .038) / .041) ** 2
    const mask = mix(flank, muzzleSkin, (.18 + b.mask) * smooth(x, .166, bridge(.328, b)))
    return mix(mask, umber, .8 * (1 - smooth(orbit, .2, 1.52)) * smooth(Math.abs(f), .66, .95))
  }, { rings: 20, nearRings: 24, steps: 2, fixedUp: [0, 1, 0], sockets: [...sockets, ...eyes] })
  for (const eye of eyes) growLids(body, root, bones, eye, b)
  legs.forEach((spec, i) => growLeg(body, root, b, hide.legs[i], spec, sockets[i], ctx.mobile))
  const comb = bearCoat(ctx, b, poll)
  body.finish(true, (surface, level) => {
    softenRoots(surface, b.cub, level, ctx.mobile)
    comb(surface, level)
  })

  const flag = new Sculpt(ctx, tail, 'Tail', false, strand(root, pelvis, [
    { bone: tail, at: position(tail, root), way: V(-1, -.2), soft: .071 },
    { bone: tip, at: position(tip, root), way: V(-.24, -1), soft: .075 },
  ]))
  flag.loft([[.054, .046, 0, .045], [-.006, .008, 0, .073], [-.042, -.062, 0, .064],
    [-.046, -.117, 0, .041], [-.04, -.14, 0, .012]],
  (p, h, f, t) => mix(b.coat, b.shade, .7 * t), { rings: 9, steps: 2 })
  flag.finish()
}

function bearFace(ctx: Coat, root: THREE.Group, bones: BearSkeleton, b: Build) {
  const { head, ears, gaze, jaw } = bones
  const x = (a: number) => bridge(a, b)
  const muzzle = new Sculpt(ctx, head, 'Muzzle', true, fixed(root, head))
  muzzle.loft([[x(.302), -.027, 0, .034, .044], [x(.328), -.037, 0, .038, .056],
    [x(.344), -.043, 0, .036, .05], [x(.349), -.047, 0, .027, .041]],
  (p, h, f) => mix(skin, umber, .12 * smooth(h, .24, .95) * (1 - Math.abs(f))), { rings: 10, nearRings: 16, steps: 2, fixedUp: [0, 1, 0] })
  const jawSkin = strand(root, head, [{ bone: jaw, at: position(jaw, root), way: V(.43, -1), soft: .082 }])
  const chin = new Sculpt(ctx, head, 'Chin', false, jawSkin)
  chin.loft([[.018, -.113, 0, .047, .085], [.086, -.127, 0, .058, .104],
    [x(.169), -.14, 0, .046, .092], [x(.25), -.143, 0, .037, .081],
    [x(.297), -.137, 0, .024, .06], [x(.315), -.131, 0, .009, .036]],
  (p, h, f, t) => mix(mix(b.shade, b.coat, .57), umber, smooth(t, .63, 1) * .42), { rings: 9, nearRings: 13, steps: 2, grain: 5 })
  for (const s of sides) {
    muzzle.loft([[x(.333), -.032, s * .045, .003], [x(.344), -.037, s * .044, .007],
      [x(.349), -.047, s * .029, .009], [x(.35), -.061, s * .014, .002]],
    0x060506, { rings: 6, steps: 2, near: 'only' })
    chin.tube([[x(.147), -.113, s * .096, .001], [x(.204), -.128, s * .088, .0034],
      [x(.265), -.135, s * .078, .0034], [x(.312), -.125, s * .05, .002]], mix(skin, b.shade, .45), 5, 2)

    const ear = ears[s === -1 ? 0 : 1], r = b.ear
    const pinna = new Sculpt(ctx, ear, 'Ear', false, strand(root, head, [
      { bone: ear, at: position(ear, root), way: V(-.3, 1, s * .72), soft: .066 },
    ]))
    pinna.loft([[.008, -.041, -s * .028, .038, .049], [0, .007, 0, .044 * r, .061 * r],
      [.004, .049 * r, s * .022, .036 * r, .057 * r], [.009, .081 * r, s * .024, .025 * r, .044 * r],
      [.012, .095 * r, s * .023, .008, .016]],
    (p, h, f, t) => mix(b.light, earSkin, smooth(-h, .16, .83) * smooth(t, .11, .4) * (1 - smooth(t, .69, .94))),
    { rings: 9, nearRings: 14, steps: 2, grain: 4 })
    pinna.finish(true, ivoryGroom(ctx, {
      hairs: [32, 16, 0, 0], length: .014,
      thick: (p, n) => smooth(p.y, .02, .072) * (1 - Math.abs(n.x)),
      lie(p, n, random, along, hair) {
        along.set(.28, 1, s * (.32 + .35 * random()))
        along.addScaledVector(n, -along.dot(n)).normalize()
        hair.lift = 1.2
        return .01 + .008 * random()
      },
    }))
  }
  muzzle.finish()
  chin.finish(true, ivoryGroom(ctx, {
    hairs: [48, 16, 0, 0], length: .022,
    thick: (p, n) => smooth(-n.y, .1, .78) * (1 - smooth(p.x, .19, .26)),
    lie(p, n, random, along, hair) {
      along.set(-1, -.34, .2 * (random() - .5)).normalize()
      hair.spread = .74
      return .014 + .017 * random()
    },
  }))

  const glass = new Sculpt(ctx, gaze, 'Eyes', true, fixed(root, gaze))
  const size = eyeSize(b)
  for (const s of sides) {
    const { axis, up, way } = eyeSocket(b, V(), s)
    const eye = (length: number, height: number, depth: number, forward: number, tint: number, pupil: boolean) => {
      const center = V(0, 0, s * eyeDepth(b)).addScaledVector(way, size * forward)
      const slices = ctx.mobile || pupil ? 4 : 6
      const rows = Array.from({ length: slices + 1 }, (_, i) => {
        const angle = Math.PI * i / slices, r = size * Math.sin(angle)
        const point = center.clone().addScaledVector(axis, -size * length * Math.cos(angle))
        return [point.x, point.y, point.z, height * r, depth * r]
      })
      glass.loft(rows, tint, { steps: 1, rings: pupil ? 6 : 9, near: pupil ? 'only' : false, fixedUp: [up.x, up.y, up.z] })
    }
    eye(.025, .019, .014, -.005, b.cub ? 0x171312 : 0x30211a, false)
    eye(.014, .013, .006, .004, 0x080708, true)
  }
  glass.finish()
  // When the bear lowers its head the chin reaches the snow before
  // the nose pad. Aim from the lower lip between them.
  return V(x(.318), -.147)
}
const clamp01 = (x: number) => x > 0 ? (x < 1 ? x : 1) : 0
const ease = (x: number) => { const c = clamp01(x); return c * c * (3 - 2 * c) }
const finite = (x: number) => Number.isFinite(x) ? x : 0

/** How much of each way of holding itself a bear is in. The six sum to 1. */
interface Stance { stand: number; sit: number; roll: number; fish: number; rest: number; slide: number }

function weigh(look: BearLook, out: Stance): void {
  // A bear lies down, sits or rolls only once it has stopped. A slide is the one that travels.
  const still = 1 - ease(look.pace)
  let sit = ease(look.sit) * still, roll = ease(look.roll) * still, fish = ease(look.fish) * still
  let rest = ease(look.rest) * still, slide = ease(look.slide)
  const total = sit + roll + fish + rest + slide
  if (total > 1) { const k = 1 / total; sit *= k; roll *= k; fish *= k; rest *= k; slide *= k }
  out.sit = sit; out.roll = roll; out.fish = fish; out.rest = rest; out.slide = slide
  out.stand = 1 - Math.min(1, total)
}

type Hole = { x: number; z: number }
const flat = () => 0
/** How fast the dips into a fishing hole come round, radians a second. */
const DIPS = .19

/** The caller poses the root, then animates the back and solves the walk. Only then can
 * paws leave their walking contacts for a rest, a roll or the near lip of a fishing hole. */
export function polarBear(ctx: Coat, root: THREE.Group, kind: BearKind, variant: number, legs: readonly LegSpec[], hipHeight: number) {
  const b = buildOf(kind, variant), cub = b.cub
  const bones = polarBearSkeleton(root, legs, hipHeight, b)
  const { trunk, pelvis, loin, chest, base, middle, upper, head, jaw, ears, tail, tip, limbs, lids, gaze } = bones
  const quirk = ctx.random() * Math.PI * 2
  bearBody(ctx, root, bones, b, legs)
  const nose = bearFace(ctx, root, bones, b)
  const rig: CreatureRig = { root, trunk, legs: limbs, fold: [.46, .28] }
  const neck = new Chain([base, middle, upper], head, [.92, .79, .71], [.43, .32, .25])
  const flag = new Chain([tail, tip], new THREE.Group(), [.92, .62], [.61, .39])
  const seat = pelvis.position.clone(), breast = chest.position.clone(), throat = base.position.clone()
  const restBlade = limbs.map(l => l.blade?.position.clone())
  const w: Stance = { stand: 1, sit: 0, fish: 0, rest: 0, roll: 0, slide: 0 }
  const point = V(), turn = new THREE.Quaternion(), desired = new THREE.Quaternion(), angles = new THREE.Euler()
  const at = V(), normal = V(), ahead = V(), pole = V(), target = V(), toe = V()
  const groundTurn = new THREE.Quaternion(), lean = new THREE.Quaternion()
  const bladeTravel = legs.map(() => 0)
  let wriggle = 0, dip = 0, reachX = 0, reachZ = 0, inspect = 0
  const belly = (cub ? .674 - .402 * b.girth : .822 - .428 * b.girth)

  function posture(pose: CreaturePose, member: CreatureMember, look: BearLook, t: number, ground: CreatureGround, hole?: Hole) {
    rig.tread = ground
    weigh(look, w)
    // Measure the reach of each paw in this heading. A shoulder must follow its own
    // contact through a change of pace or a turn, even if it takes only half a step.
    const gait = pose.gait ?? member.spec.species.walk
    for (let i = 0; i < legs.length; i++) {
      if (!legs[i].fore) continue
      const foot = pose.feet[i]
      const x = ((foot.x - pose.x) * pose.hx + (foot.z - pose.z) * pose.hz) / member.spec.scale
      bladeTravel[i] = THREE.MathUtils.clamp((x - legs[i].footX) / (.5 * gait.stride * gait.duty), -1, 1)
    }
    dip = 0
    if (w.fish) {
      // The hole is a painted surface. Aim the toes just inside its edge, never below the ice.
      const scale = member.spec.scale
      const dx = hole ? hole.x - pose.x : 0, dz = hole ? hole.z - pose.z : 0
      const a = (dx * pose.hx + dz * pose.hz) / scale, z = (dz * pose.hx - dx * pose.hz) / scale
      const length = Math.hypot(a - .58, z - .21)
      if (!cub && hole && length > .36 / scale && length < .36 / scale + 1.12 && a > .75) {
        const rim = .31 / (scale * length)
        reachX = a + (.58 - a) * rim
        reachZ = z + (.21 - z) * rim
        dip = Math.max(0, Math.sin(finite(t) * DIPS + quirk)) ** 14
      } else { w.rest += w.fish; w.fish = 0 }
    }
    inspect = ease(look.inspect ?? 0) * w.stand * (1 - ease(look.pace))
  }

  function animate(t: number, look: BearLook) {
    t = finite(t)
    const pace = clamp01(look.pace) * (1 - w.slide), cycle = 2 * Math.PI * finite(look.stride)
    const alert = ease(look.alert), play = ease(look.play) * (1 - pace) * w.stand
    const sniff = ease(look.feed) * (1 - alert) * w.stand
    const lying = w.rest + w.fish + w.slide
    const bounce = (cub ? .1 : .031) * play * Math.max(0, Math.sin(t * 3.4 + quirk)) ** 4
    const breath = Math.sin(t * (cub ? 2.22 : 1.36) + .42 * Math.sin(t * .54) + quirk)
    wriggle = 2.7 * t + quirk
    const roll = Math.PI * w.roll
    const settle = smooth(w.roll, 0, .36)
    const step = pace * Math.sin(cycle - .4)
    const watch = (time: number) => Math.tanh(2.65 * Math.sin(time * .39 + .57 * Math.sin(time * .64) + quirk))
    const lookTo = Math.max(-2.24, Math.min(2.24, finite(look.turn)))
    const idle = (1 - alert) * (1 - pace) * (1 - sniff) * (w.stand + w.sit)
    const follow = (part: keyof Gaze, lag: number) =>
      (alert * (look.gaze?.[part] ?? lookTo) + .31 * idle * watch(t - lag)) * (1 - w.roll) - .32 * inspect
    const yaw = follow('head', .1)

    // Lower the body, not its root. The shadow and feet stay in the terrain frame.
    // Carry the weight lower in stride, especially on a grade. Otherwise the
    // downhill elbow locks as the paw lands and the uphill knee snaps on lift.
    const drop = pace * (.025 + Math.min(.065, .18 * Math.abs(trunk.rotation.z)))
    const seated = hipHeight - drop - belly * lying - (cub ? .374 : .452) * w.sit
    const tuck = 1 - smooth(w.roll, .3, .5)
    const support = ((cub ? .306 : .348) + (.019 + .1 * tuck) * Math.sin(roll)) * b.girth
    trunk.position.y = THREE.MathUtils.lerp(seated, support, settle)
    if (roll) trunk.rotateX(roll)
    pelvis.position.copy(seat)
    pelvis.position.z += -.034 * step - .055 * inspect - .061 * w.fish * dip
    pelvis.rotation.set(.04 * step - .105 * Math.sin(roll), -.04 * step, .43 * w.sit - .04 * sniff)
    loin.rotation.set(-.039 * step + .08 * settle * Math.sin(t * 2.1), .045 * step,
      .085 * w.sit - .083 * sniff + .011 * pace * Math.sin(2 * cycle))
    chest.position.copy(breast)
    chest.position.y += .006 * breath - .038 * sniff - .024 * lying
    chest.rotation.set(-.037 * step + .13 * Math.sin(roll), .053 * step + .096 * follow('chest', .46),
      -.16 * sniff + .8 * bounce - .05 * w.sit)
    for (const [i, limb] of limbs.entries()) {
      if (!limb.blade) continue
      const blade = limb.blade, rest = restBlade[i]!
      const forward = bladeTravel[i] * w.stand
      const reach = i === 0 ? w.fish * dip + inspect : 0
      blade.position.copy(rest)
      blade.position.x += .021 * forward + .041 * reach
      blade.position.y += .012 * forward - .033 * sniff + .028 * reach + .33 * bounce
      blade.rotation.z = .116 * forward + .19 * reach + .16 * lying + bounce
    }

    // Hold the muzzle's direction while the back moves underneath it. Sniff height comes
    // from the snow under the actual nose, including on the downhill side of a step.
    base.position.copy(throat)
    base.position.x += .082 * sniff
    base.position.y -= .087 * sniff
    const bob = pace * (.035 * Math.sin(2 * cycle) - .078)
    const lift = .26 * alert + .16 * play + bob + .011 * breath
    const neckPitch = lift * w.stand - 1.26 * sniff - .45 * w.sit - .47 * w.rest - .36 * w.fish
      + .27 * w.slide - .53 * w.roll - .37 * inspect
    neck.spread(.68 * follow('neck', .25), neckPitch, .11 * play * Math.sin(2.3 * t))
    placeOf(chest, root, point, turn)
    angles.set(.17 * play * Math.sin(t * 2.3) + .16 * w.roll * Math.sin(1.7 * t),
      yaw + .078 * sniff * Math.sin(t * 1.4), .53 * lift - .89 * sniff - .07 * w.sit
        - .16 * w.rest - .25 * w.fish + .13 * w.slide - .45 * inspect, 'YZX')
    // During a roll carry the head round with the trunk, rather than aiming through the snow.
    desired.setFromEuler(angles)
    if (w.roll) desired.premultiply(lean.setFromAxisAngle(ahead.set(1, 0, 0), roll))
    desired.premultiply(turn.invert())
    // Uphill the chin crosses the snow before the neck finishes bending.
    // Let the terrain take over early and guide the last part of the dip.
    const noseDown = smooth(sniff, .38, .9)
    mouthToGround(neck, head, nose, desired, 1.18, rig.tread ?? flat, noseDown, .034 + .005 * Math.sin(t * 4))
    flag.trail(t, .11, (time, trail) => {
      trail.y = .12 * pace * Math.sin(cycle - .82) + .11 * Math.sin(time * 1.19 + quirk) + .45 * w.sit
      trail.z = -.39 * lying - .3 * w.sit + .05 * Math.sin(time * 2.3 + quirk)
    })
    const blink = smooth(Math.cos(t * 1.24 + .18 * Math.sin(t * .7) + quirk), .992, .99992)
    const shut = Math.max(blink, w.rest)
    const close = shut * eyeSize(b)
    lids.position.set(.161 + .018 * close, .038 - .037 * close, 0)
    lids.scale.z = 1 + .21 * close
    gaze.position.z = (1 - shut) * -.004 * Math.tanh(3 * (follow('eyes', 0) - yaw))
    jaw.rotation.z = -.025 * sniff * Math.max(0, Math.sin(t * 5)) - .07 * play
    for (const [i, ear] of ears.entries()) {
      const flick = Math.max(0, Math.cos(t * 1.6 + 2.4 * i + quirk)) ** 42
      ear.rotation.x = sides[i] * (.055 * Math.sin(t * .8 + i) + .23 * flick - .11 * alert)
    }
  }

  function paws(pose: CreaturePose, member: CreatureMember) {
    const scale = member.spec.scale, ground = rig.tread ?? flat
    const height = (x: number, z: number) =>
      (ground(pose.x + scale * (x * pose.hx - z * pose.hz), pose.z + scale * (z * pose.hx + x * pose.hz)) - pose.y) / scale
    const lying = w.rest + w.fish
    for (const [i, limb] of limbs.entries()) {
      const spec = legs[i], { fore, hipX, footZ } = spec, side = Math.sign(footZ)
      const sit = fore ? 0 : w.sit, study = i === 0 ? inspect : 0
      const weight = sit + lying + w.roll + w.slide + study
      const swing = pose.feet[i].swing
      if (!weight && !swing) continue
      placeOf(limb.foot, root, at, turn)
      if (swing) {
        // A long paw cannot leave at a hoof's steep angle. Roll off the toes.
        const lift = Math.sin(Math.PI * swing)
        turn.multiply(lean.setFromAxisAngle(ahead.set(0, 0, 1), (fore ? .66 : .35) * lift))
      }
      pole.set(fore ? -1 : 1, 0, 0)
      let walk = 1
      if (weight) {
        // Unload the high paws first. By the time the shoulder lands they
        // must travel with it or the standing targets pull them through the ribs.
        const carry = smooth(w.roll, side > 0 ? .065 : .025, side > 0 ? .33 : .285)
        const phase = Math.max(carry, smooth(weight, .03 + .085 * (i % 2), .85 + .085 * (i % 2)))
        walk = 1 - phase
        const probe = i === 0 ? dip * w.fish : 0
        const reach = cub ? .43 : .52
        // Step the heels out before folding. With heels tucked under its hips the
        // knees rose above the pelvis and the top of each thigh folded inward.
        const heels = cub ? .53 : .675
        // Sweep the elbows back alongside the ribs while the wrists skim
        // beside the breast. Pulling both back folds the arm up through the blade.
        const forward = (fore ? reach : heels) * lying + heels * sit + (fore ? .26 : -.65) * w.slide + .20 * study
        const wide = (fore ? .035 : .16) * lying + .16 * sit + (fore ? .27 : .086) * w.slide
        const x = hipX + forward / weight, z = footZ + side * wide / weight
        target.set(x, height(x, z) + .44 * study, z)
        normal.set(height(x - .05, z) - height(x + .05, z), .1, height(x, z - .05) - height(x, z + .05))
        padTurn(normal, ahead.set(1, 0, side * (.61 * sit + (fore ? .02 : .38) * lying)), groundTurn)
        if (study) groundTurn.multiply(lean.setFromAxisAngle(ahead.set(0, 0, 1), -.57 * study))
        pole.y = fore ? -.5 * w.slide : 0
        pole.z = side * (.14 * sit + (fore ? .54 : .14) * lying + (fore ? -.32 : .44) * w.slide)
        if (probe) {
          toe.set(.225 * b.paw, .014, 0).applyQuaternion(groundTurn)
          target.lerp(point.set(reachX, height(reachX, reachZ) + .026, reachZ).sub(toe), probe)
          target.y += .103 * Math.sin(Math.PI * probe)
        }
        if (w.roll) {
          placeOf(limb.upper, root, point)
          const onSide = Math.sin(Math.PI * w.roll)
          const stretch = (cub ? .62 : .754) + .046 * Math.sin(wriggle + i * 2.1) * w.roll
          ahead.set(fore ? .13 : .19, -stretch, side * (.112 - .081 * onSide)).applyQuaternion(trunk.quaternion)
          point.add(ahead)
          point.y = Math.max(point.y, height(point.x, point.z) + .155 * onSide)
          target.lerp(point, smooth(w.roll, 0, .18))
          groundTurn.slerp(trunk.quaternion, smooth(w.roll, 0, .2))
          groundTurn.multiply(lean.setFromAxisAngle(ahead.set(0, 0, 1), .28 * w.roll))
          pole.applyQuaternion(trunk.quaternion)
        }
        at.lerp(target, phase)
        at.y += .092 * Math.sin(Math.PI * phase)
        turn.slerp(groundTurn, phase)
      }
      solveLimb(limb, root, spec, { at, turn, pole, walk, limit: 1.45 })
    }
  }
  /** `dipsAt`: a moment, in its own seconds, at which its paw is right down in the hole. The shield is fitted to it. */
  return { rig, posture, animate, paws, dipsAt: (Math.PI / 2 - quirk) / DIPS }
}
