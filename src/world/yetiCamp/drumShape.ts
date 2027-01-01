import { type BufferAttribute, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { Camp, cos, path, PI, sin, V } from './objects/surface'
import { DRUM } from './drumSite'
import type { Detail, Ground } from './fire/hearth'

const TAU = 2 * PI
const cedar = 0x763718, darkCedar = 0x4b2314, cut = 0xd28a4c, knot = 0x51261b, spruce = 0x1b626c
const skin = 0xf4dcb2, rawhide = 0xe8c793, cordDark = 0xb87b45, ochre = 0xa84621, gold = 0xcf8c47
const slate = 0x474c54, slateHi = 0x747b84, snowCol = 0xe3f3fc
const tint = (hex: number, light = 1) => new Color(hex).multiplyScalar(light)
const polar = (a: number, r: number, y: number) => new V(r * cos(a), y, r * sin(a))
export const drumYaw = DRUM.yaw - PI
export const campX = (x: number, z: number) => DRUM.x + cos(drumYaw) * x + sin(drumYaw) * z
export const campZ = (x: number, z: number) => DRUM.z - sin(drumYaw) * x + cos(drumYaw) * z

/** Smooth organic snow-drift collar banking cleanly outside the grounded stone plinth. */
function snowCollar(c: Camp, innerR: number, outerR: number, height: number) {
  const cols = c.steps(12, 20, 24, 32)
  c.frame.panel(cols, 3, (u, v) => {
    const a = u * TAU
    const wobble = 1 + .05 * sin(5 * a + .8) + .03 * cos(3 * a)
    const r = innerR + (outerR - innerR) * v * wobble
    const x = r * cos(a), z = r * sin(a)
    const snow = c.ground(x, z)
    const rise = height * (1 - v) * (1 - .45 * v)
    return new V(x, snow - .04 + rise, z)
  }, (_, v) => tint(snowCol, .74 + .26 * (1 - v)), true)
}

/** Grounded carved ring of glacial hearth stones with a crisp flat bevelled top seat. */
function stonePlinth(c: Camp, outerR: number, topR: number, seatR: number, topY: number, lobes: number) {
  const cols = c.steps(14, 24, 28, 40)
  const tiers: readonly [r: number, h: number, shade: number][] = [
    [outerR, 0, .74],
    [outerR * .985, .42, .86],
    [topR * 1.02, .82, .96],
    [topR, 1.0, 1.02],
    [seatR, 1.0, .82],
  ]
  const last = tiers.length - 1
  c.frame.panel(cols, last, (u, v) => {
    const a = u * TAU
    const [rBase, hFrac] = tiers[Math.round(v * last)]
    const lobe = Math.abs(sin(lobes * a * .5))
    const bulge = hFrac < 1 ? (.97 + .04 * lobe) : 1
    const r = rBase * bulge
    const x = r * cos(a), z = r * sin(a)
    const footY = c.ground(x, z) - .18
    const rimY = topY * (hFrac < .99 ? (.96 + .04 * lobe) : 1)
    return new V(x, footY + (rimY - footY) * hFrac, z)
  }, (u, v) => {
    const a = u * TAU
    const [, hFrac, shade] = tiers[Math.round(v * last)]
    const crevice = Math.pow(Math.abs(sin(lobes * a * .5)), .35)
    const grain = .08 * sin(17 * a + 5 * v) + .05 * cos(9 * a - 3 * v)
    const baseCol = new Color(slate).lerp(new Color(slateHi), .22 + .38 * hFrac * crevice)
    return baseCol.multiplyScalar(shade * (.78 + .24 * crevice) * (1 + grain))
  }, true)
  // Solid grounded base floor spanning the stone plinth so sloping snow never opens a gap underneath.
  c.frame.panel(c.steps(10, 14, 16, 20), 2, (u, v) => {
    const a = u * TAU, r = outerR * .92 * (1 - .45 * v)
    const x = r * cos(a), z = r * sin(a)
    return new V(x, c.ground(x, z) - .17 + .04 * (1 - v), z)
  }, () => tint(slate, .6), true)
}

/** Stretched top rawhide membrane (UV island shifted +4 in Y for procedural hide shader). */
function topMembrane(c: Camp, radius: number, topY: number) {
  c.frame.panel(c.steps(14, 28, 28, 42), c.steps(1, 3, 3, 5),
    (u, v) => polar(u * TAU, radius * v, topY - .009 * v ** 6),
    (u, v) => tint(skin, 1 - .21 * v ** 5 + .075 * v * cos(16 * u * TAU)))
}

/** Grounded low circular tribal powwow drum on a carved timber-and-stone hearth ring (#1669). */
function buildPowwowDrum(c: Camp, topY: number) {
  const baseY = .32
  stonePlinth(c, .64, .615, .55, .19, 8)
  snowCollar(c, .625, .665, .07)

  // Low continuous carved cedar hearth-ring cradle seated cleanly atop the stone plinth at y = 0.19.
  const ringCols = c.steps(16, 28, 32, 44)
  const ringBands: readonly [r: number, y: number, dye: number][] = [
    [.58, .185, knot], [.602, .205, darkCedar], [.605, .265, cedar], [.588, .305, knot], [.612, .35, cut],
  ]
  c.frame.panel(ringCols, ringBands.length - 1, (u, v) => {
    const [r, y] = ringBands[Math.round(v * (ringBands.length - 1))]
    const a = -TAU * u
    // Four subtle carved hearth-light flutes in the low solid skirt ring.
    const carve = c.detail ? -.012 * Math.max(0, cos(4 * a)) ** 2 * sin(PI * v) : 0
    return polar(a, r + carve, y)
  }, (u, v) => {
    const [, , dye] = ringBands[Math.round(v * (ringBands.length - 1))]
    return tint(dye, .88 + .14 * sin(31 * TAU * u + 2 * v))
  }, true)

  // Broad low cylindrical bentwood powwow drum shell (diameter 1.24 m, height 0.62 m).
  const bands: readonly [r: number, y: number, dye: number][] = c.detail === 0
    ? [[.59, baseY, knot], [.62, (baseY + topY) / 2, cedar], [.61, topY - .01, skin]]
    : [
        [.56, baseY, knot],
        [.628, baseY + .035, cut],
        [.630, baseY + .085, cut],
        [.602, baseY + .11, knot],
        [.612, baseY + .15, gold],
        [.605, baseY + .18, cedar],
        [.614, (baseY + topY) / 2, cedar],
        [.605, topY - .15, cedar],
        [.612, topY - .12, spruce],
        [.606, topY - .085, knot],
        [.628, topY - .055, cut],
        [.630, topY - .02, cut],
        [.60, topY - .004, skin],
        [.588, topY - .055, knot],
      ]
  const cols = c.steps(16, 28, 32, 44)
  const row = (v: number) => bands[Math.round(v * (bands.length - 1))]
  const stave = (u: number) => Math.round(u * cols) % Math.max(1, Math.round(cols / 16)) === 0
  c.frame.panel(cols, bands.length - 1, (u, v) => {
    const [r, y, dye] = row(v)
    return polar(-TAU * u, r - (dye === cedar && c.detail && stave(u) ? .006 : 0), y)
  }, (u, v) => {
    const a = TAU * u, grain = sin(37 * a + 2 * v + .5 * sin(11 * a + 3 * v))
    const dye = row(v)[2]
    return tint(dye, (.91 + .16 * grain + .14 * sin(5 * a)) * (dye === cedar && c.detail && stave(u) ? .56 : 1))
  }, true)

  if (!c.detail) return
  // 16 taut crisscrossing rawhide side lashings + spruce/ochre binding wraps.
  for (let i = 0; i < 16; i++) {
    for (const s of [-1, 1]) {
      const lace = (t: number) => polar(TAU * (i + t * s) / 16, .634 + (.011 + s * .011) * sin(t * PI), baseY + .055 + (topY - baseY - .095) * t)
      c.rod(path(2, lace), .013, tint(s > 0 ? rawhide : cordDark))
      if (s > 0) c.rod([lace(.42), lace(.58)], .018, tint(i % 2 ? spruce : ochre))
    }
  }
  // Four restrained ceremonial hanging charms around the firelit front arc.
  if (c.detail === 2) {
    for (const ang of [-PI * .78, -PI * .58, -PI * .42, -PI * .22]) {
      const top = polar(ang, .635, topY - .06)
      const mid = polar(ang, .648, topY - .22)
      const tip = polar(ang, .642, topY - .34)
      c.rod([top, tip], .009, tint(cordDark))
      c.rod([mid.clone().add(new V(0, .024, 0)), mid.clone().add(new V(0, -.024, 0))], .019, tint(spruce))
      c.rod([tip.clone().add(new V(0, .035, 0)), tip], .016, tint(skin, .95))
    }
  }
}

function withGrain(c: Camp, activeEnd: number, frostEnd: number) {
  const g = c.frame.geometry(), p = g.getAttribute('position')
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    if (i >= activeEnd && i < frostEnd) {
      const corner = (i - activeEnd) % 4
      uv[i * 2] = corner % 2 ? 1 : -1
      uv[i * 2 + 1] = corner < 2 ? -5 : -3
    } else {
      uv[i * 2] = p.getX(i)
      uv[i * 2 + 1] = p.getZ(i) + (i < activeEnd ? 4 : 0)
    }
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  return g
}

export function drumShape(ground: Ground, detail: Detail, mobile: boolean) {
  const y = ground(DRUM.x, DRUM.z)
  const c = new Camp((x, z) => ground(campX(x, z), campZ(x, z)) - y, detail, mobile, 0)

  // Put the vibrating membrane first (vertices 0 .. activeEnd) so `shake()` updates only one contiguous range.
  topMembrane(c, DRUM.headRadius, DRUM.head)
  const activeEnd = c.frame.vertexCount

  // Three crossing frost-dust discs keep a soft round silhouette from any camera angle.
  const grains = c.steps(0, 25, 30, 44)
  for (let i = 0; i < grains; i++) {
    const dye = () => tint(0xe3faff, 1.45)
    c.frame.panel(1, 1, (u, v) => new V(2 * u - 1, 2 * v - 1, 0), dye)
    c.frame.panel(1, 1, (u, v) => new V(0, 2 * u - 1, 2 * v - 1), dye)
    c.frame.panel(1, 1, (u, v) => new V(2 * v - 1, 0, 2 * u - 1), dye)
  }
  const frostEnd = c.frame.vertexCount

  buildPowwowDrum(c, DRUM.head)

  const geometry = withGrain(c, activeEnd, frostEnd)
  const p = geometry.getAttribute('position') as BufferAttribute
  const offsets = p.array.slice(activeEnd * 3, frostEnd * 3)
  geometry.rotateY(drumYaw).translate(DRUM.x, y, DRUM.z)

  const restY = Float32Array.from({ length: activeEnd }, (_, i) => p.getY(i))
  const weights = Float32Array.from({ length: activeEnd }, (_, i) =>
    Math.max(0, 1 - ((p.getX(i) - DRUM.x) ** 2 + (p.getZ(i) - DRUM.z) ** 2) / (DRUM.headRadius ** 2)))

  let last = NaN
  function shake(age: number, force: number) {
    const t = age < .42 ? age : -1
    if (last === t) return
    last = t
    const dip = t < 0 ? 0 : -.019 * force * Math.cos(87 * t) * Math.exp(-15 * t)
    for (let i = 0; i < activeEnd; i++) p.setY(i, restY[i] + dip * weights[i])
    for (let i = 0; i < grains; i++) {
      const a = i * 2.4, dt = Math.max(0, t - .005 * (i % 4))
      const life = Math.min(1, dt / (.24 + .04 * (i % 5)))
      const r = DRUM.headRadius * .86 + .085 * sin(i) + life * .23
      const h = y + DRUM.head + life * (1 - life) * (.51 + .42 * force + .39 * cos(5 * i))
      const size = (.016 + .008 * sin(13 * i)) * sin(PI * Math.sqrt(life))
      const x = DRUM.x + r * cos(a), z = DRUM.z + r * sin(a)
      for (let j = i * 12; j < (i + 1) * 12; j++) {
        const k = j * 3
        p.setXYZ(activeEnd + j, x + size * offsets[k], h + size * offsets[k + 1], z + size * offsets[k + 2])
      }
    }
    p.clearUpdateRanges()
    p.addUpdateRange(0, frostEnd * 3)
    p.needsUpdate = true
  }

  shake(Infinity, 0)
  return { geometry, shake }
}

export function strikerShape(mobile: boolean) {
  const c = new Camp(() => 0, 1, mobile, 0)
  const rod = (a: number, b: number, r: number, dye: number) =>
    c.rod([new V(a, 0, 0), new V(b, 0, 0)], r, tint(dye))
  rod(-.17, DRUM.shaft, .033, cut)
  // A herringbone hide wrap and the two last turns of dyed wool under
  // the felt. Both sit in the striker draw and follow the grip.
  c.frame.panel(mobile ? 6 : 8, mobile ? 6 : 10, (u, v) => {
    const a = u * TAU, r = .039 + .003 * cos(a * 2 + v * 10 * PI)
    return new V(-.144 + .286 * v, r * cos(a), r * sin(a))
  }, (u, v) => tint(knot, 1 + .43 * cos(u * TAU * 2 + v * 10 * PI)), true)
  rod(-.19, -.145, .047, spruce)
  rod(.41, .52, .048, spruce)
  for (const x of [.145, .41, .47]) rod(x, x + .024, .05, gold)
  c.frame.panel(mobile ? 9 : 12, mobile ? 5 : 7, (u, v) => {
    const a = TAU * u, b = PI * v
    const r = DRUM.felt * sin(b) * (1 + .043 * sin(a * 5 + b))
    return new Vector3(DRUM.shaft - DRUM.felt * cos(b), r * cos(a), r * sin(a))
  }, (u, v) => tint(v < .18 ? ochre : v < .26 ? gold : 0xf6e2bf, .82 + .18 * sin(TAU * 7 * u + 5 * v) + .14 * v))
  return withGrain(c, 0, 0)
}
