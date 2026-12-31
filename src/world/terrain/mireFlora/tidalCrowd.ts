import { Color, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Sphere, StreamDrawUsage } from 'three/webgpu'
import { attribute, cos as cosine, normalGeometry, uniform, vec3 } from 'three/tsl'
import { faunaRange } from '../../../../shared/faunaParams'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { applyCurve } from '../../curve'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { Tissue, v, type Surface } from './tidalShapes'
import { danceAt, tidalSeats } from './tidalSeats'
import { assignVenueOutfits, createAccessoryWardrobe, type GeckoOutfit } from './tidalAccessories'
import type { GeckoActor } from './geckoSocialRig'

const { sin, cos } = Math
const dyes = [0x4af8b0, 0xff8274, 0xad8aff, 0x64cdff, 0xffb44d, 0xe876c6, 0x89df54, 0x5be8d4]
const ink = 0x171330, ice = 0xf2ffff

/** Pure natural unadorned sculpted gecko miniature (#1690 Wave 3).
 * Zero baked-in sunglasses or wrist cuffs so unadorned geckos read 100% natural,
 * while decorated geckos receive strictly unique procedural accessories from the wardrobe. */
function* miniature(near: boolean, mobile: boolean) {
  const t = new Tissue(near, mobile)
  const n = t.sample(10, 6)
  const back = [
    [-1.03, 0.11, 0.22, 0.004], [-0.88, 0.09, 0.19, 0.046], [-0.73, 0.1, 0.09, 0.061],
    [-0.56, 0.13, 0.02, 0.092], [-0.39, 0.17, 0, 0.13], [-0.21, 0.2, 0, 0.173],
    [-0.04, 0.275, 0, 0.178], [0.09, 0.39, 0, 0.151], [0.16, 0.51, 0, 0.137], [0.24, 0.55, 0, 0.02],
  ]
  t.rings(n, back.length, (j, a) => {
    const [x, y, z, r] = back[j]
    const belly = cos(a) < -0.45
    t.vertex(v(x - 0.45 * r * cos(a), y + r * cos(a), z - r * sin(a)), belly ? 0xffd798 : j % 3 ? 0xeaffef : 0x7197b0, 0.46, belly ? 1 : 0)
  })
  function oval(x: number, y: number, z: number, w: number, h: number, d: number, col: number, l: number, band = 1, tilt = 0) {
    const rows = w > 0.14 ? t.sample(7, 4) : 3
    t.rings(w > 0.1 ? n : t.sample(6, 4), rows + 1, (j, a) => {
      const u = (Math.PI * j) / rows
      const r = j === rows ? 0 : sin(u), dx = w * cos(a) * r, dz = d * sin(a) * r
      t.vertex(v(x + dx * cos(tilt) + dz * sin(tilt), y - h * cos(u), z + dz * cos(tilt) - dx * sin(tilt)), col, l, band)
    }, true)
  }
  // Head, cream throat sac, gentle smile crease.
  oval(0.238, 0.577, 0, 0.284, 0.162, 0.23, 0xffffff, 0.52, 0)
  oval(0.348, 0.524, 0, 0.187, 0.08, 0.19, 0xffd28c, 0.38)
  oval(0.434, 0.53, 0, 0.104, 0.013, 0.145, ink, 0.12)
  for (const s of [-1, 1]) {
    const a = -s * 0.65
    t.stem([v(0.493, 0.53, 0), v(0.46, 0.535, 0.099 * s), v(0.393, 0.549, 0.15 * s)], 0.011, ink, ink, 0.06, 1, 0, 1, 0.59)
    if (near && !mobile) oval(0.482, 0.594, 0.056 * s, 0.014, 0.01, 0.011, ink, 0.1)
    // Natural bright expressive gecko eyes (amber-gold iris, dark vertical pupil, crisp catchlight).
    oval(0.335, 0.655, s * 0.168, 0.054, 0.086, 0.088, 0xffb84a, 0.92, 1, a)
    oval(0.358, 0.657, s * 0.188, 0.026, 0.062, 0.032, ink, 0.08, 1, a)
    if (near) oval(0.369, 0.678, s * 0.198, 0.014, 0.018, 0.014, ice, 2.2, 2, a)
    for (const e of [-1, 1]) {
      const hand = e > 0
      const socket = hand ? v(0.06, 0.36, s * 0.11) : v(-0.22, 0.179, s * 0.103)
      const elbow = hand ? v(0.025, 0.38, s * 0.337) : v(-0.38, 0.12, s * 0.254)
      const foot = hand ? v(0.178, 0.54 + s * 0.066, s * 0.405) : v(-0.164, 0.041, s * 0.34)
      t.stem([socket, elbow, foot], 0.078, 0xffffff, 0xffffff, 0.46, 0, 0, 1, 0.56)
      oval(foot.x, foot.y, foot.z, 0.093, 0.045, 0.065, 0xf2fff1, 0.54, 0)
      if (near && !mobile) {
        for (const i of [-1, 0, 1]) {
          const tip = foot.clone().add(v(0.133 - 0.022 * i * i, hand ? 0.068 : -0.02, i * 0.068))
          t.stem([foot, tip], 0.022, 0xffffff, 0xefffff, 0.46, 0, 0, 1, 0.65)
        }
      }
    }
  }
  return yield* t.geometry()
}

export function raveSkin() {
  const material = new MeshStandardNodeMaterial({ name: 'Tidal iridescence', roughness: 0.44 })
  const tint = attribute<'vec4'>('raveTint', 'vec4')
  const light = uniform(0)
  const p = attribute<'vec4'>('response', 'vec4')
  const colour = attribute<'vec3'>('color', 'vec3').mul(p.x.lessThan(0.5).select(tint.xyz, vec3(1)))
  const shimmer = cosine(light.add(tint.w)).mul(0.56).add(1.23)
  const base = normalGeometry.y.mul(0.4).add(1.03)
  material.colorNode = colour
  material.emissiveNode = colour.mul(p.z).mul(p.x.greaterThan(1.5).select(shimmer, base)).mul(hotExposureNode())
  material.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({ object }) => Number(object?.userData.fade ?? 1)))
  applyCurve(material)
  return { material, light }
}

function upload(attribute: InstancedBufferAttribute, count: number) {
  attribute.clearUpdateRanges()
  if (!count) return
  attribute.addUpdateRange(0, count * attribute.itemSize)
  attribute.needsUpdate = true
}

const tint = new Color(), pose = new Matrix4(), localMat = new Matrix4(), parentMat = new Matrix4()
const miniHeadOffset = new Matrix4().makeTranslation(0.24, 0.60, 0)
const miniTorsoOffset = new Matrix4().makeTranslation(0.06, 0.36, 0)
const actorHeadOffset = new Matrix4().makeTranslation(0.03, -0.01, 0)
const actorTorsoOffset = new Matrix4().makeTranslation(0.04, 0.04, 0)

export function* clubCast(
  near: boolean,
  mobile: boolean,
  roof: Surface[],
  sea: number,
  skin: ReturnType<typeof raveSkin>,
  seed = 1690,
  constrain?: (m: Matrix4, seat: number, beat: number) => void,
) {
  const seats = tidalSeats(roof, sea)
  const bodies = new InstancedMesh(yield* miniature(near, mobile), skin.material, seats.length)
  const dye = new InstancedBufferAttribute(new Float32Array(4 * seats.length), 4)
  bodies.geometry.setAttribute('raveTint', dye)
  seats.forEach((s, i) => {
    tint.setHex(dyes[i % dyes.length])
    dye.setXYZW(i, tint.r, tint.g, tint.b, s.phase)
  })
  bodies.instanceMatrix.setUsage(StreamDrawUsage)
  bodies.boundingSphere = new Sphere(v(0, 3, 0), 38)
  bodies.name = 'Tidal dancers'

  // Venue-wide strict-unique outfit table covering up to 32 rigged actors + all instanced crowd geckos.
  const ACTOR_SLOTS = 32
  const outfits: readonly GeckoOutfit[] = assignVenueOutfits(ACTOR_SLOTS + seats.length, seed)
  const wardrobe = createAccessoryWardrobe(near, mobile, skin.material, Math.max(32, seats.length))

  const inverse = new Matrix4()
  function update(
    beat: number,
    actors: GeckoActor[],
    frame: Matrix4,
    player?: { x: number; z: number },
  ) {
    skin.light.value = (beat % 1) * 2 * Math.PI
    const fraction = Math.min(1, faunaRange.value) * (near ? 1 : 0.56)
    bodies.count = Math.round(seats.length * fraction)
    wardrobe.reset()

    // 1. Update roaming friend groups, conversing circles, loose stage dancers, and climbers
    //    and attach each decorated crowd gecko's strictly unique outfit pieces.
    for (let i = 0; i < bodies.count; i++) {
      const seat = seats[i]
      if (seat.parent >= 0) bodies.getMatrixAt(seat.parent, parentMat)
      const mat = danceAt(seat, beat, seat.parent >= 0 ? parentMat : undefined, sea, player)
      if (!seat.climb && seat.parent<0) constrain?.(mat,i,beat)
      bodies.setMatrixAt(i, mat)

      const outfit = outfits[ACTOR_SLOTS + i]
      if (outfit?.decorated) {
        if (outfit.eyewear !== 'none') {
          localMat.multiplyMatrices(mat, miniHeadOffset)
          wardrobe.stamp(outfit.eyewear, localMat, outfit.primaryColor, seat.phase)
        }
        if (outfit.headwear !== 'none') {
          localMat.multiplyMatrices(mat, miniHeadOffset)
          wardrobe.stamp(outfit.headwear, localMat, outfit.accentColor, seat.phase + 1.1)
        }
        if (outfit.ornament !== 'none') {
          localMat.multiplyMatrices(mat, miniTorsoOffset)
          wardrobe.stamp(outfit.ornament, localMat, outfit.primaryColor, seat.phase + 2.2)
        }
      }
    }
    upload(bodies.instanceMatrix, bodies.count)

    // 2. Attach strictly unique outfit pieces to decorated rigged hero GeckoActors
    //    (leaving unadorned actors 100% natural!).
    inverse.copy(frame).invert()
    for (let idx = 0; idx < actors.length; idx++) {
      const outfit = outfits[idx]
      if (!outfit?.decorated) continue
      const actor = actors[idx]
      actor.root.updateMatrixWorld(true)
      if (outfit.eyewear !== 'none' || outfit.headwear !== 'none') {
        pose.multiplyMatrices(inverse, actor.skull.matrixWorld).multiply(actorHeadOffset)
        if (outfit.eyewear !== 'none') wardrobe.stamp(outfit.eyewear, pose, outfit.primaryColor, idx * 1.7)
        if (outfit.headwear !== 'none') wardrobe.stamp(outfit.headwear, pose, outfit.accentColor, idx * 1.7 + 0.9)
      }
      if (outfit.ornament !== 'none') {
        pose.multiplyMatrices(inverse, actor.chest.matrixWorld).multiply(actorTorsoOffset)
        wardrobe.stamp(outfit.ornament, pose, outfit.primaryColor, idx * 1.7 + 1.9)
      }
    }
    wardrobe.commit()
  }

  return { bodies, wardrobe, outfits, update }
}
