import type { HardParts } from '../hardParts'
import * as T from 'three/webgpu'
import { rng } from '../noise'
import { closeTubes, type Grid } from '../tubeJoin'
import { crownPetal, farCrownBud } from './crownPetals'

export const species = ['spire', 'crown', 'lantern', 'lotus', 'pad'] as const
export type Kind = typeof species[number]
export type Tier = 0 | 1 | 2
export type Perch = { start: T.Vector3; end: T.Vector3; normal: T.Vector3 }
const { sin, cos, PI, abs } = Math
const tau = 2 * PI
const color = (hex: number, gain = 1) => new T.Color(hex).multiplyScalar(gain)
const polar = (a: number, r: number, y: number, w = 0) =>
  new T.Vector3(r * cos(a) - w * sin(a), y, r * sin(a) + w * cos(a))

// Also sampled by the harvestmen. Keep the seed sequence and the grid
// diagonal with the mesh so their feet walk on the same buttresses we draw.
function spirePoint(a: number, reach: number, v: number, s: number) {
  const crest = 1 - s*s, t = .42 * (1-v) ** 2
  return polar(a + .77 * (1-v), .15 + reach * v ** 1.6 + .23 * crest,
    .55 * crest * sin(v * PI) - .24, s * (.19 + .23 * sin(v * PI)))
    .add(polar(t * 3.9, .55 * sin(PI * t), t * 6.9 - .18))
}

const rootReach = (random: () => number) => 1.55 + random() * .72
const rootSteps = 10, rootWidth = 8
export function spireRoots() {
  const random = rng(802)
  return Array.from({ length:8 }, (_, i) => {
    const reach = rootReach(random)
    return Array.from({ length:rootSteps+1 }, (_, j) =>
      Array.from({ length:rootWidth+1 }, (_, k) =>
        spirePoint(tau*i/8, reach, j/rootSteps, k*2/rootWidth-1)))
  })
}

interface Sample {
  p: T.Vector3
  tint: T.Color
  light?: T.Color
  vein?: number
  uv?: number[]
  bulb?: number
  /** At night, 0 where not given: above 0 what it keeps of its own light, below 0 how brightly its veins are lit. */
  night?: number
  /** How much of its plant's heart shines on it at night. */
  spill?: number
}

// Distances in metres. Each specimen becomes a single indexed instancing source.
export function grow(kind: Kind, tier: Tier, seed: number, measure?: HardParts) {
  const perches: Perch[] = []
  const pick = (hero: number, mid: number, far: number) => [hero, mid, far][tier]
  /** Light in a petal's veins that comes and goes along them, so no vein is lit from end to end. The far petals are too coarse to hold that: theirs is even, and as much. */
  const broken = (s: number, t: number, i: number) =>
    (tier === 2 ? .38 : Math.max(0, sin(t * 9 + i * 2.4 + 2 * abs(s)) * cos(s * 2.6 + i * 1.7)) ** .7) * sin(PI * Math.min(1, t * 1.15)) ** .5 * (1 - s ** 6)
  const random = rng(seed)
  const pos: number[] = [], pigment: number[] = [], glow: number[] = [], tissue: number[] = [], index: number[] = []
  const grids: Grid[] = []
  // At a pointed end the whole row has the same position. Keep the UV seam
  // but omit the zero-area halves of the last quads in the distant mesh.
  function patch(nx: number, ny: number, point: (u: number, v: number) => Sample, pole?: 'base' | 'tip' | 'both') {
    grids.push([pos.length / 3, nx, ny])
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const u = i / nx, v = j / ny, k = pos.length / 3
      const s = point(u, v)
      pos.push(s.p.x, s.p.y, s.p.z)
      pigment.push(...s.tint.toArray(), s.spill ?? 0)
      glow.push(...(s.light?.toArray() ?? [0, 0, 0]), s.night ?? 0)
      tissue.push(...(s.uv ?? [u, v]), s.vein ?? 0, s.bulb ?? 0)
      if (i && j) {
        if (tier < 2 || j !== 1 || (pole !== 'base' && pole !== 'both')) index.push(k - nx - 2, k - nx - 1, k)
        if (tier < 2 || j !== ny || (pole !== 'tip' && pole !== 'both')) index.push(k - nx - 2, k, k - 1)
      }
    }
  }
  function pearl(center: T.Vector3, r: number, hue: number, shine: number) {
    patch(pick(6, 4, 3), pick(4, 3, 2), (u, t) => ({
      p: polar(u * tau, r * sin(t * PI), r * 1.35 * cos(t * PI)).add(center),
      tint: color(hue), light: color(hue, shine), night: 1,
    }), 'both')
  }

  const tall = kind === 'spire'
  if (tall || kind === 'crown') {
    const neck = tall ? 6.9 : 3.1
    const axis = (v: number) => polar(v * 3.9, (tall ? .55 : .22) * sin(PI * v), v * neck - .18)
    const girth = (v: number) => (tall ? .48 : .34) + .77 * (1 - v) ** 6 + .45 * v ** 5
    measure?.record('trunk', axis, girth, .19)
    if (tier === 0) {
      for (const angle of [0, PI]) {
        // Climb one of the actual spiral ribs below the first leaf.
        const ridge = (v: number) => polar(angle + 2 * v, girth(v) * 1.19, 0).add(axis(v))
        perches.push({ start: ridge(.21), end: ridge(tall ? .29 : .28), normal: polar(angle + .49, 1, 0) })
      }
    }
    // The coarse rings cut across the ridges. Restore the lost girth between ribs.
    patch(pick(64, 32, 12), pick(19, 11, 5), (u, v) => {
      const rib = (.5 + .5 * cos(8 * tau * u)) ** 2
      const r = girth(v)
      return {
        p: polar(tau * u + 2 * v, r * ((tier === 2 ? .977 : .92) + .27 * rib), 0).add(axis(v)),
        tint: color(0x20132c).lerp(color(0x337665), rib * .84 + .15 * v),
        light: color(0x15eeb6, .19 * rib ** 4 * v ** 2), vein: -.8,
        // Lit in lengths along each rib, no two ribs at the same height. A smaller mesh draws its ribs wider, so
        // they are dimmer there: the light is the same.
        night: pick(2.6, 1.9, 1.7) * Math.max(0, sin(v * 13 + Math.floor(u * 8 + .5) * 2.4)),
      }
    })
    for (let i = 0; i < 8; i++) {
      const a = tau * i / 8, reach = rootReach(random)
      // The crown's short buttress turns upright at the foot. Draw the
      // outside of that rounded face and measure the same centre and radius.
      const width = (v: number) => tall ? .19 + .23 * sin(v * PI) : .36
      const rib = (v: number, s: number, centre = false) => {
        if (!tall) {
          const t = 1 - Math.max(0, 1 - v * 2) ** 2
          const edge = centre ? 0 : width(v) * cos(s * PI)
          return polar(a + .77 * (1 - t), .15 + (reach - .15) * t + edge,
            -.42 + (1 - v) * (3 + 1.25 * v), sin(s * PI) * width(v))
        }
        return spirePoint(a, reach, v, s)
      }
      measure?.record('root', v => rib(v, 0, true), width)
      patch(pick(rootWidth, 4, 2), pick(rootSteps, 5, 2), (u, v) => {
        const s = u * 2 - 1, crest = 1 - s * s
        return {
          p: rib(v, s),
          tint: color(0x1c132f).lerp(color(0x39806d), crest * .79), vein: -.55,
        }
      })
    }
    // Turn the flattened leaf section with the rising spine. Closed lenticular
    // cross sections give the lip a fleshy underside even when viewed from below.
    const count = tall ? 24 : 21
    for (let i = 0; i < count; i++) {
      const f = i / (count - 1), a = i * 2.399963
      const base = tall ? .51 + .48 * f : .32 + Math.floor(i / 7) * .29
      const reach = (tall ? 3.8 : 3.34) * (1 - (tall ? .78 : .57) * f ** 2) * (1 + .085 * sin(i * 4))
      const lift = (tall ? 1.07 : .33) + (tall ? 2.8 : 1.6) * f + .24 * cos(i * 8)
      const bend = (tall ? .64 : .36) * (1 - .71 * f)
      const plum = i % (tall ? 7 : 6) === 1 || f > (tall ? .78 : .68)
      const width = (tall ? 1.23 : 1.02) * (1 - .41 * f ** 3)
      // Spend the distant triangles on following the curl. The underside
      // alone carries both edges and the low point of the folded blade.
      const petal = (u: number, t: number) => {
        const section = tier === 2 ? -PI * u : tau * u
        const s = -cos(section), flesh = sin(section), hump = sin(PI * t)
        // Both sides share the same vertices at distance. Use their mean tint.
        const relief = tier === 2 ? 0 : flesh
        const edge = abs(s), keel = Math.exp(-s * s * 26)
        const w = width * (.17 * (1 - t) + hump ** (tall ? .57 : .42) * (.48 + .95 * t) * (tall && tier === 2 ? 1.045 : 1))
        const scallop = sin(tau * 4 * t + i) * edge ** 4
        const farCrown = !tall && tier === 2
        const thickness = w * ((farCrown ? .33 : .29) * flesh + .39 * edge ** 2 + .075 * keel + (tall ? .08 : .18) * scallop + .2 * s)
        const angle = a + (tall ? .81 : .22) * t ** 1.4
        const r = .14 + reach * (t + .12 * hump) - thickness * (.36 + .58 * t)
        const y = lift * t + bend * sin(t * tau) + (tall ? .49 : .24) * t ** 7 + thickness * .82
        const p = polar(angle, r, y, s * w * (1 + .07 * scallop)).add(axis(base))
        const tint = color(plum ? 0x200e3b : 0x081d32)
          .lerp(color(plum ? 0x913567 : 0x08866d), hump * .73 + .23 * t)
          .lerp(color(plum ? 0xff85bd : 0x72edbc), t ** 5 * .74 + .24 * edge ** 5)
        return {
          p, tint: tint.multiplyScalar((farCrown ? .67 : .62) + .34 * t + .19 * relief + .13 * cos(PI * s * 3)),
          light: color(plum ? 0xff439e : 0x11f6d4, .24 * keel * hump + .41 * t ** 7 + .1 * edge ** 6),
          vein: .38 + .56 * t, uv: [s * .5 + .5, .76 * t],
          // From the ground the lowest petals show their rims, where veins crowd into a bright scribble: few are lit there.
          night: f > .4 || i % 3 === 0 ? -broken(s, t, i) * (f > .4 ? 1 : Math.max(0, flesh)) : 0,
          spill: Math.max(0, f - .55) / .45 * (1 - t) ** 2,
        }
      }
      if (tier === 0 && (tall ? i >= 12 && i < 16 : i >= 14 && i < 18)) {
        // The raised keel of the real blade, sampled at its mesh vertices.
        const start = petal(.25, 7 / 12).p, end = petal(.25, 9 / 12).p
        const across = petal(.3125, 7 / 12).p.sub(petal(.1875, 7 / 12).p)
        const normal = across.cross(end.clone().sub(start)).normalize()
        if (normal.y < 0) normal.negate()
        perches.push({ start, end, normal })
      }
      if (!tall && tier > 0) crownPetal(tier === 2, petal, { pos, pigment, glow, tissue, index })
      else patch(pick(16, 8, 2), tier === 0 ? 12 : 6, petal, 'tip')
    }
    // The nectar well and a ring of golden dewdrops.
    if (!tall && tier === 2) patch(12, 4, farCrownBud(axis(1)), 'both')
    else patch(pick(32, 16, 8), pick(8, 5, 3), (u, t) => ({
      p: polar(u * tau, (.52 + .14 * cos(tau * u * 7)) * sin(t * PI), t * 3.05).add(axis(1)),
      tint: color(0xcc466d), light: color(0xff9644, .7 + t), vein: .84,
      night: 1.7 * (1 - t) ** .8,
    }), 'both')
    if (tier < 2) for (let i = 0; i < 9; i++)
      pearl(polar(tau * i / 9, .49, 2.06 + .26 * sin(i * 4)).add(axis(1)), .092, 0xffca51, 2)
  }

  if (kind === 'lantern') {
    // A continuous curled pedicel meets the narrow end of each suspended bladder.
    for (let i = 0; i < 5; i++) {
      const a = [0, 2.93, 1.41, 4.42, .45][i]
      const h = [4.82, 3.93, 2.75, 5.76, 3.27][i]
      const reach = [1.77, 1.68, .97, .94, 1.1][i]
      const hue = [0xff9026, 0x37ffee, 0xffac33, 0xc16bff, 0xdb62ff][i]
      const stem = (v: number) => {
        // Ease the lateral motion to zero so the stem turns down into the calyx.
        const t = v + v ** 7 * (1 - v)
        return polar(a, reach * (.61 * t - .17 * sin(t * tau) + .39 * t ** 6),
          -.14 + h * (1.49 * v - .49 * v ** 3) + .45 * sin(v * PI) - .12 * v ** 9, .44 * sin(t * tau))
      }
      const width = (t: number) => .045 + .135 * (1 - t) ** 3 + .059 * t ** 12
      measure?.record('stem', stem, width)
      patch(pick(9, 6, 3), pick(23, 12, 8), (u, t) => {
        const tangent = stem(t + .001).sub(stem(t - .001)).normalize()
        const side = polar(a, 0, 0, 1)
        const front = tangent.clone().cross(side).normalize()
        const r = width(t)
        return {
          p: stem(t).addScaledVector(front, cos(u * tau) * r)
            .addScaledVector(front.cross(tangent), sin(u * tau) * r),
          tint: color(0x122332).lerp(color(0x247663), t), vein: -.72,
          light: color(hue, (.035 + .16 * cos(3 * PI * u) ** 8) * t + .21 * t ** 12),
        }
      })
      const tip = stem(1), size = i === 0 || i === 1 ? 1.04 : .81
      patch(pick(32, 16, 8), pick(20, 10, 6), (u, v) => {
        const rib = .5 + .5 * cos(tau * u * 8)
        // All eight far vertices land on the bright crests of the ribs.
        const light = tier === 2 ? .5 : rib
        const r = size * (.28 + .46 * v) * sin(PI * v) ** .65
        return {
          p: polar(u * tau + .28 * v, r * (.93 + .07 * rib), -size * v * 1.51).add(tip),
          tint: color(0x301134).lerp(color(hue), .54 * v),
          light: color(hue, (.24 + .39 * light + .3 * v) * sin(v * PI) ** .56),
          vein: .91, uv: [1 - abs((u * 8) % 2 - 1), v], bulb: 1, night: 1,
        }
      }, 'both')
      for (let k = 0; k < 6; k++) patch(pick(4, 2, 1), pick(9, 4, 2), (u, t) => ({
        p: polar(k * tau / 6 + .64 * t, size * (.04 + .44 * t + .09 * sin(t * PI)),
          -.66 * size * t + .09 * (1 - t) ** 2, .14 * (2 * u - 1) * sin(t * PI) ** .65).add(tip),
        tint: color(0x0e2731).lerp(color(0x39c59a), t), vein: .4, spill: .5 * t ** 2,
      }), 'both')
      pearl(tip.clone().add(new T.Vector3(0, -size * 1.52, 0)), .067, hue, 3)
    }
  }

  if (kind === 'lotus' || kind === 'pad') {
    for (let i = 0; i < 12; i++) patch(pick(10, 5, kind === 'pad' ? 5 : 4), pick(11, 6, 3), (u, t) => {
      const a = (i + u) * .494, lip = .5 + .5 * sin(17 * a)
      return {
        p: polar(a, 1.57 * t * (1 + .042 * sin(a * 7)),
          .022 + .035 * t + (.09 + .12 * lip) * t ** 8 + .045 * abs(2 * u - 1) * t),
        tint: color(0x082235).lerp(color(0x117563), .37 + .42 * t + .21 * lip),
        vein: .59 * t, light: color(0x54ffc1, .14 * t ** 14), bulb: -1,
        night: i % 4 ? 0 : -broken(2 * u - 1, t, i),
      }
    }, 'base')
    if (kind === 'lotus') {
      for (let i = 0; i < 28; i++) {
        const a = i * 2.4, f = i / 28
        patch(pick(10, 6, 2), pick(13, 6, 4), (u, v) => {
          // Keep the last two sixths where the petal hooks sharply upwards.
          const t = tier === 2 ? Math.min(v * 4, 1 + 2 * v) / 3 : v
          const s = 2 * u - 1, w = (.36 - .15 * f) * sin(PI * t) ** .78 * (tier === 2 ? 1.05 : 1)
          const fold = tier === 2 ? .38 * s * s - .05 : .45 * s * s + .15 * cos(PI * s * 3)
          return {
            p: polar(a + .25 * t ** 2, .065 + (1.15 - f) * t,
              .12 + (.19 + .82 * f) * t + .23 * sin(t * PI) + .19 * t ** 8 + w * fold, w * s),
            tint: color(f < .38 ? 0x37216c : 0x90104c).lerp(color(f < .38 ? 0x46eeff : 0xffa49a), t ** 2),
            light: color(f < .38 ? 0x669aff : 0xff5a8e, .07 + .55 * t ** 3), vein: .79,
            night: i % 4 ? 0 : -broken(s, t, i),
            spill: f * (1 - t) ** 2,
          }
        }, 'both')
      }
      for (let i = 0; i < 14; i++) {
        const a = i * 2.4, h = 1.18 + random() * .37
        const filament = (t: number) => polar(a + .41 * t, .065 + .26 * t ** 3, .33 + (h - .33) * t)
        patch(3, pick(7, 3, 1), (u, t) => ({
          p: polar(u * tau, .012, 0).add(filament(t)), tint: color(0xff9327), light: color(0xffb326, 1.3), night: .5 * (1 - t),
        }))
        pearl(filament(1), .047, 0xffc531, 3.6)
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.userData.perches = perches
  geo.setIndex(index)
  for (const [name, data] of Object.entries({ position: pos, pigment, glow, tissue }))
    geo.setAttribute(name, new T.Float32BufferAttribute(data, name === 'position' ? 3 : 4))
  geo.computeVertexNormals()
  closeTubes(geo, grids)
  geo.computeBoundingBox()
  return geo
}
