import { type BufferAttribute, Color, Vector3 } from 'three/webgpu'
import { Camp, cos, path, PI, sin, V } from './objects/surface'
import { DRUM, drumFeet } from './drumSite'
import type { Detail, Ground } from './fire/hearth'

const TAU = 2 * PI, top = DRUM.head, base = top - .61
const cedar = 0xa35028, cut = 0xe29750, knot = 0x54271d, spruce = 0x186771
const skin = 0xffe6ba, ochre = 0xcb5426, gold = 0xf5ad48
const tint = (hex: number, light = 1) => new Color(hex).multiplyScalar(light)
const polar = (a: number, r: number, y: number) => new V(r * cos(a), y, r * sin(a))
export const drumYaw = DRUM.yaw - PI
export const campX = (x: number, z: number) => DRUM.x + cos(drumYaw) * x + sin(drumYaw) * z
export const campZ = (x: number, z: number) => DRUM.z - sin(drumYaw) * x + cos(drumYaw) * z

function cradle(c: Camp) {
  for (const { x, z } of drumFeet) {
    const foot = c.foot(x, z, -.18)
    const leg = (t: number) => new V(x * (1 - .31 * sin(PI * t)), foot.y + (base - foot.y) * t, z * (1 - .41 * t))
    c.rod(path(c.steps(1, 2, 3, 4), leg), .089, tint(0x794028))
    const snow = c.ground(x, z)
    c.frame.panel(c.steps(4, 5, 6, 8), 3, (u, v) => {
      const r = .185 * (1 - .8 * v) * (1 + .1 * sin(3 * u * TAU + z))
      return new V(x + r * cos(u * TAU), snow - .065 + .164 * Math.sqrt(v), z + r * sin(u * TAU))
    }, (_, v) => tint(0xe5f6ff, .62 + .38 * v), true)
    if (c.detail) c.rod([leg(.63), leg(.75)], .098, tint(spruce))
  }
  for (const s of [-1, 1]) {
    const rail = (t: number) => new V(.625 * t, base - .075 + .123 * t ** 6, .212 * s)
    c.rod(path(c.steps(3, 4, 6, 8), u => rail(2 * u - 1)), .098, tint(0x8e4427))
    c.rod([new V(.287 * s, .36, -.29), new V(.287 * s, .36, .29)], .059, tint(knot))
    for (const end of [-1, 1]) {
      const tip = rail(end)
      // End grain, a turquoise collar and a carved bone plug on each horn.
      c.rod([rail(.91 * end), tip], .104, tint(spruce))
      c.rod([tip, rail(1.036 * end)], .081, tint(cut))
      if (c.detail === 2) c.rod([rail(1.03 * end), rail(1.06 * end)], .04, tint(skin))
    }
  }
}

function shell(c: Camp) {
  // A rolled lip over each cut stave. The darker edge of the stave lies in
  // its shallow groove, with grain running from there to the opposite hoop.
  // Turn the hoops, bindings and staves in one section. This saves six
  // long sweeps per drum, and the laces still pass over the top binding.
  const bands = c.detail === 0 ? [[.58, 0, knot], [.61, .5, cedar], [.61, .98, skin]] :
    [[.54, 0, knot], [.635, .05, cut], [.637, .115, cut], [.605, .15, knot],
      [.616, .2, gold], [.607, .23, cedar], [.616, .51, cedar], [.607, .77, cedar],
      [.616, .8, gold], [.61, .85, knot], [.635, .9, skin], [.637, .96, skin], [.596, .994, skin]]
  const columns = c.steps(14, 28, 28, 42)
  const row = (v: number) => bands[Math.round(v * (bands.length - 1))]
  const joint = (u: number) => Math.round(u * columns) % (columns / 14) === 0
  c.frame.panel(columns, bands.length - 1, (u, v) => {
    const [r, f, dye] = row(v)
    return polar(-TAU * u, r - (dye === cedar && joint(u) ? .007 : 0), base + .61 * f)
  }, (u, v) => {
    const a = TAU * u, grain = sin(39 * a + 2 * v + .6 * sin(11 * a + 3 * v))
    const dye = row(v)[2]
    return dye === cedar ? tint(cedar, (.91 + .18 * grain + .19 * sin(5 * a)) * (c.detail && joint(u) ? .52 : 1))
      : tint(dye, .96 + .07 * grain)
  }, true)
  if (!c.detail) return
  for (let i = 0; i < 14; i++) {
    for (const s of [-1, 1]) {
      // Opposite strands pass over and under instead of cutting through the barrel.
      const lace = (t: number) => polar(TAU * (i + t * s) / 14, .639 + (.012 + s * .014) * sin(t * PI), base + .054 + .5 * t)
      c.rod(path(2, lace), .012, tint(s === 1 ? 0xffdc9a : 0xe8ae70))
      if (c.detail === 2 && s > 0) c.rod([lace(.39), lace(.59)], .022, tint(i % 2 ? spruce : ochre))
    }
  }
}

/** The concentric paint is part of the hide itself. No decal, texture or duplicate face. */
function membrane(c: Camp) {
  const rings = c.detail === 0 ? [0, .62] : c.detail === 1 ? [0, .38, .46, .54, .61] :
    [0, .07, .095, .12, .17, .29, .32, .338, .355, .39, .47, .485, .51, .53, .57, .61]
  const last = rings.length - 1
  const ring = (v: number) => Math.round(last * v)
  c.frame.panel(c.steps(14, 21, 28, 42), last, (u, v) => {
    const i = ring(v), a = TAU * u
    const star = i === 4 || i === 9 ? .044 * cos(7 * a) + .014 * sin(14 * a) : 0
    return polar(a, rings[i] + star, top - (i === last ? .009 : 0))
  }, (u, v) => {
    const i = ring(v), a = TAU * u
    const pigment = c.detail === 2 ? [gold, gold, ochre, spruce, skin, skin, skin, ochre, skin,
      spruce, spruce, gold, ochre, skin, skin, 0xb97548][i] : i === 2 ? spruce : skin
    return tint(pigment, .98 + .045 * sin(14 * a) * v + .052 * cos(23 * a + v * 4))
  })
}

export function drumShape(ground: Ground, detail: Detail, mobile: boolean) {
  const y = ground(DRUM.x, DRUM.z)
  const c = new Camp((x, z) => ground(campX(x, z), campZ(x, z)) - y, detail, mobile, 0)
  membrane(c)
  const hide = c.frame.vertexCount
  // Tiny ice grains share the opaque timber draw. They shrink to nothing as they settle.
  const grains = c.steps(0, 0, 12, 22)
  for (let i = 0; i < grains; i++) {
    c.frame.panel(3, 1, (u, v) => polar(TAU * u, v ? 0 : 1, v), () => tint(0xf1fcff), true)
  }
  cradle(c)
  shell(c)
  const geometry = c.frame.geometry()
  geometry.rotateY(drumYaw).translate(DRUM.x, y, DRUM.z)
  const p = geometry.getAttribute('position') as BufferAttribute
  const rest = Float32Array.from({ length: hide }, (_, i) => p.getY(i))
  const weights = Float32Array.from({ length: hide }, (_, i) =>
    Math.max(0, 1 - ((p.getX(i) - DRUM.x) ** 2 + (p.getZ(i) - DRUM.z) ** 2) / .61 ** 2))
  let last = NaN
  function shake(age: number, force: number) {
    const t = age < .42 ? age : -1
    if (last === t) return
    last = t
    const dip = t < 0 ? 0 : -.019 * force * Math.cos(87 * t) * Math.exp(-15 * t)
    for (let i = 0; i < hide; i++) p.setY(i, rest[i] + dip * weights[i])
    for (let i = 0; i < grains; i++) {
      const a = i * 2.4, dt = Math.max(0, t - .016 * (i % 4))
      const life = Math.min(1, dt / (.24 + .04 * (i % 5)))
      const r = .52 + .085 * sin(i) + life * .23
      const h = y + top + life * (1 - life) * (.45 + .32 * force + .27 * cos(5 * i))
      const size = .016 * Math.sin(Math.PI * Math.sqrt(life))
      for (let j = 0; j < 6; j++) {
        const w = j < 3 ? size : 0
        p.setXYZ(hide + i * 6 + j, DRUM.x + r * cos(a) + w * cos(j * TAU / 3),
          h + (j < 3 ? -size : size), DRUM.z + r * sin(a) + w * sin(j * TAU / 3))
      }
    }
    p.clearUpdateRanges()
    p.addUpdateRange(0, (hide + grains * 6) * 3)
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
  rod(-.14, .14, .036, knot)
  rod(-.19, -.145, .047, spruce)
  rod(.41, .52, .048, spruce)
  for (const x of [.145, .41, .47]) rod(x, x + .024, .05, gold)
  c.frame.panel(mobile ? 9 : 12, mobile ? 5 : 7, (u, v) => {
    const a = TAU * u, b = PI * v
    const r = DRUM.felt * sin(b) * (1 + .025 * sin(a * 5 + b))
    return new Vector3(DRUM.shaft - DRUM.felt * cos(b), r * cos(a), r * sin(a))
  }, (u, v) => tint(0xffedce, .87 + .09 * sin(TAU * 7 * u + 5 * v) + .08 * v))
  return c.frame.geometry()
}
