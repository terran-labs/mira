/** Four craft designed in local proportions. generateCraft recentres and scales the
 * solids, the emitters and their lights together. The nose is along +X. */
import { outerTube } from './sculpture'
import type { ClassBuilder, Detail } from './classes'
import type { CraftLight } from './types'
import { type CraftMeshes, type PartRole, type V3, cross, dot, sub } from './mesh'

const PI = Math.PI
const TAU = 2 * PI
const ice: V3 = [.27, .88, 1]
const amber: V3 = [1, .54, .14]
const lamp = (position: V3, colour: V3, size: number, phase = 0): CraftLight =>
  ({ position, colour, size, phase, kind: 'core' })
const steps = (n: number, point: (t: number) => V3) => Array.from({ length: n + 1 }, (_, i) => point(i / n))
const around = (n: number, point: (angle: number) => V3) =>
  Array.from({ length: n }, (_, i) => point(i * TAU / n))

/** Taper both ends so a short strip of light dies away inside the shell. */
function filament(m: CraftMeshes, role: PartRole, path: V3[], r: number, sides = 5) {
  outerTube(m, role, path, path.map((_, i) => r * Math.min(1, i * .75, (path.length - 1 - i) * .75)), sides)
}

/** A spun bezel and a recessed luminous iris on a horizontal flat.
 * Its opening faces down, so the lip projects below the centre. */
function iris(m: CraftMeshes, d: Detail, x: number, y: number, z: number, r: number) {
  const seg = [48, 20, 8][d.level]
  const circles = (role: PartRole, profile: number[][]) => m.ringGrid(role, profile.map(([w, h]) =>
    around(seg, a => [x + w * r * Math.cos(a), y - r * h, z - w * r * Math.sin(a)])))
  circles('trim', d.level === 2 ? [[1, -.04], [.76, .16], [.45, .04]]
    : [[1, -.05], [.98, .025], [.82, .15], [.76, .16], [.69, .08], [.68, .04], [.4, .04]])
  circles('glow', [[.68, .05], [.60, .055]])
  if (d.level !== 2) circles('trim', [[.6, .05], [.51, .08], [.34, .065]])
  circles('glow', [[.35, .066], [0, .115]])
}

// The continuous dark pressure vessel is visible through a curving cut between
// two overlapping nacre shells. The cut narrows at the nose and opens aft.
export const capsule: ClassBuilder = (m, rng, form, _scale, d) => {
  const oval = form === 'lozenge'
  const r = (oval ? .228 : .167) * (.94 + rng() * .12)
  const rise = .026 + rng() * .036
  const n = [68, 25, 12][d.level], k = [26, 10, 5][d.level]
  const point = (t: number, a: number, rho: number): V3 => {
    const x = Math.cos(t * PI)
    const width = r * Math.sqrt(Math.max(0, 1 - x ** (oval ? 2 : 4))) * (1 + .09 * x)
    return [.5 * x, rise * (x * x - .35) + width * rho * Math.cos(a) * (oval ? .66 : .93),
      width * rho * Math.sin(a)]
  }
  const cut = (t: number) => .13 - .25 * Math.cos(t * TAU - .35) + .12 * Math.sin(t * PI)
  const section = (t: number, half: number, u: number, rho: number) => {
    const side = half === 0 ? 1 : -1
    const opening = (.065 + .13 * t) * Math.sin(t * PI)
    const angle = half * PI + (2 * u - 1) * (PI * .5 - side * cut(t) - opening)
    return point(t, angle, rho * (1 + .018 * Math.cos(angle * 4)))
  }
  const rows = Array.from({ length: n + 1 }, (_, i) => i / n)
  m.ringGrid('trim', rows.map(t => around(k * 2, a => point(t, a, .89))))
  const lights: CraftLight[] = []
  for (const half of [0, 1]) {
    const shell = rows.map(t => [
      section(t, half, 0, .86), section(t, half, 0, .976),
      ...steps(k, u => section(t, half, .015 + .97 * u, 1)),
      section(t, half, 1, .976), section(t, half, 1, .86),
    ])
    m.ringGrid('hull', shell, false)
  }
  for (const side of [-1, 1]) {
    const slit = (t: number) => point(t, side * (PI * .5 - cut(t)), .894)
    lights.push(lamp(slit(.38), ice, .016))
    if (d.level === 2) continue
    filament(m, 'glow', steps(n, v => slit(.11 + .73 * v)), .0026)
    // Short, individually recessed gills follow the widening end of the cut.
    for (let i = 0; i < (d.level === 0 ? 13 : 5); i++) {
      const t = .54 + i * (d.level === 0 ? .014 : .036)
      filament(m, 'trim', steps(4, v => {
        const u = t + .022 * v
        return point(u, side * (PI * .5 - cut(u) + .028 + .115 * v), .922)
      }), .003, 4)
    }
    if (d.level === 0) {
      // An inset under the white lip sweeps down towards the stern. Follow
      // the shell's local section as the oval narrows at both ends.
      const cheek = (v: number, f: number, rho: number) => {
        const t = .18 + v * .64
        const halfWidth = .039 * Math.sin(v * PI) ** .65
        const u = .426 - .085 * v * v + f * halfWidth
        return section(t, 1, .5 - side * u, rho)
      }
      const ridge = [-1, -.8, -.22, .45, .82, 1]
      m.ringGrid('trim', Array.from({ length: 53 }, (_, i) => ridge.map(f =>
        cheek(i / 52, -side * f, 1.024 - .028 * f * f))), false)
      filament(m, 'glow', steps(32, v => cheek(.10 + .48 * v, .62, 1.017)), .0017)
      for (let i = 0; i < 9; i++) {
        filament(m, 'glow', steps(6, v => cheek(.63 + i * .023 + v * .013,
          -.55 + v * 1.1, 1.026)), .0015)
      }
      for (const at of [.245, .72, .745]) {
        filament(m, 'trim', steps(32, u => section(at + .043 * Math.cos(u * PI), 0,
          .5 + side * (.015 + .46 * u), 1.001)), .0013)
      }
    }
  }
  return { variant: oval ? 'Opaline lozenge' : 'Split nacre capsule', glowColour: ice, lights, veils: [] }
}

// Two vaulted spindles close together at the ends. Between them a suspended
// core is visible through the length of the hull from either broadside.
export const cigar: ClassBuilder = (m, rng, form, _scale, d) => {
  const w = (.087 + .025 * rng()) * (form === 'banded' ? 1.17 : 1)
  const gap = .35 + .19 * rng()
  const n = [72, 22, 13][d.level], k = [36, 14, 8][d.level]
  const lights: CraftLight[] = []
  const station = (t: number, side: number, a: number, rho = 1): V3 => {
    const q = Math.cos(PI * t)
    const radius = Math.sqrt(Math.max(0, 1 - q ** (form === 'cylinder' ? 10 : 4)))
    const vault = gap * (1 - q * q) + .27 - .07 * q
    const y = side * vault + rho * (.4 + .08 * side) * Math.cos(a)
    return [.5 * q, w * (radius * y + .12 * q * q),
      w * radius * rho * Math.sin(a) * (1 + .08 * side * Math.cos(a))]
  }
  for (const s of [-1, 1]) {
    m.ringGrid('hull', Array.from({ length: n + 1 }, (_, i) => around(k, a => station(i / n, s, a))))
    if (d.level === 2) continue
    for (const flank of [-1, 1]) {
      const rim = (t: number, angle: number, rho: number) =>
        station(t, s, flank * (PI * .5 + s * angle), rho)
      filament(m, 'trim', steps(n, v => rim(.04 + .92 * v, .46, 1)), .0038)
      filament(m, 'glow', steps(n, v => rim(.07 + .86 * v, .56, 1)), .0017)
    }
    const count = form === 'banded' ? 11 : 5
    if (d.level === 0) for (let i = 0; i < count; i++) {
      const t = .19 + .62 * i / (count - 1)
      for (const offset of [0, .005]) {
        // Eleven paired bands on both vaults repeat this small loop 44 times.
        const rib = steps(24, a => station(t + offset + .015 * Math.cos(TAU * a), s, TAU * a, 1.006))
        filament(m, 'trim', rib, offset ? .0009 : .002)
      }
    }
  }
  const lens = (t: number, a: number): V3 => [.30 * Math.cos(PI * t), .014 * Math.sin(PI * t) * Math.cos(a),
    .032 * Math.sin(PI * t) * Math.sin(a)]
  m.ringGrid('trim', Array.from({ length: n + 1 }, (_, i) => around(k, a => lens(i / n, a))))
  for (const side of [-1, 1]) {
    const line = (t: number) => lens(t, side * PI * .5)
    lights.push(lamp(line(.5), amber, .012))
    if (d.level !== 2) for (let i = 0; i < 9; i++) {
      filament(m, 'glow', steps(4, v => line(.15 + .08 * i + .048 * v)), .0023, 4)
    }
  }
  return { variant: form === 'cigar' ? 'Cathedral spindle' : form === 'banded' ? 'Fluted spindle' : 'Vaulted cylinder',
    glowColour: amber, lights, veils: [] }
}

// Sweep an airfoil from port to starboard. The thick chine carries the
// highlights across the leading edge. A saddle rolls into the spine above.
// Each family uses the same section for the hull, the rim and the sockets.
// Keep a flat landing under each iris even on the raised tips of the second family.
export const triangle: ClassBuilder = (m, rng, form, _scale, d, family = 0) => {
  const delta = form === 'black-triangle'
  const bow = form === 'boomerang'
  const mantle = family === 1, spire = family === 2, lyre = family === 3
  const sweep = (.75 + .07 * rng()) * (mantle ? .76 : spire ? 1.09 : 1)
  const depth = (.056 + .019 * rng()) * (mantle ? 1.24 : spire ? 1.48 : lyre ? .91 : 1)
  const n = [96, 42, 16][d.level]
  const lightColour: V3 = rng() < .5 ? [1, .75, .42] : [.62, .88, 1]
  const deck = (z: number, u: number, h: number): V3 => {
    const v = Math.abs(z)
    const edge = (Math.sqrt(v * v + .0025) - .05) / .95125
    const arc = bow ? edge * edge : edge
    const leading = mantle ? arc * (.56 + .44 * edge)
      : spire ? .64 * edge + .36 * arc : lyre ? arc + .085 * Math.sin(2 * PI * edge) : arc
    const x = .49 - sweep * leading
    const stock = -.38 + .115 * (1 - edge) ** 2 - .037 * Math.cos(5 * z * PI) * (1 - v)
    const trailing = mantle ? -.29 + .18 * edge ** 2 - .075 * Math.sin(PI * edge) ** 2
      : spire ? -.52 + .105 * Math.sin(PI * edge) ** 2
      : lyre ? -.39 + .29 * (1 - edge) ** 3 - .07 * Math.sin(PI * edge) ** 2 : stock
    const chord = mantle ? .42 - .28 * edge : spire ? .30 - .21 * edge
      : lyre ? .162 + .13 * Math.sin(PI * edge) ** 2 - .062 * edge : (.35 - .24 * edge) * (bow ? .78 : 1)
    const tail = delta ? (family ? Math.min(x - .055, trailing) : stock) : x - chord
    const tip = Math.sqrt(Math.max(0, 1 - v ** 12))
    const keel = lyre ? .46 + .68 * Math.exp(-52 * (v - .38) ** 2)
      : .48 + .52 * Math.exp(-(spire ? 38 : mantle ? 8 : 16) * z * z)
    const lift = family ? (spire ? 1.25 : mantle ? -.4 : .91) * Math.max(0, (v - .74) / .26) ** 2 : .48 * v ** 4
    return [x + (tail - x) * (u * tip + (1 - tip) * .4),
      depth * ((h > 0 ? h * keel : h) * tip + lift), z * .5]
  }
  // In section the first vertex faces forward. Negative Y first keeps
  // the winding outward for an increasing Z station.
  const section = [[0, 0], [.012, -.22], [.10, -.39], [.23, -.44], [.77, -.44], [.92, -.39],
    [1, -.08], [.99, .09], [.84, .28], [.56, .68], [.34, 1], [.19, .89], [.05, .52], [.007, .19]]
  m.ringGrid('hull', Array.from({ length: n + 1 }, (_, i) =>
    section.map(([u, h]) => deck(Math.sin(PI * (i / n - .5)), u, h))))
  const lights: CraftLight[] = []
  for (const v of [-.63, 0, .63]) {
    const [x, y, z] = deck(v, !v && delta ? .29 : .53, -.44)
    const size = delta ? (v === 0 ? .054 : .046) : .024
    iris(m, d, x, y, z, size)
    lights.push(lamp([x, y - .12 * size, z], lightColour, size * .24, .5 + v * .6))
    if (d.level === 0) {
      // Concentric sockets and a break in each quarter of the dial make
      // the underside readable even when the halo faces the observer.
      for (let q = 0; q < 4; q++) {
        const arc = (t: number, r: number): V3 => {
          const a = (q + .08 + .84 * t) * PI * .5
          return [x + size * r * Math.cos(a), y - .002, z + size * r * Math.sin(a)]
        }
        filament(m, 'trim', steps(17, t => arc(t, 1.14)), size * .065)
        filament(m, 'glow', steps(10, t => arc(t, 1.29)), size * .018)
      }
    }
  }
  if (d.level !== 2) for (const side of [-1, 1]) {
    const rail = (role: PartRole, start: number, end: number, u: number, h: number, width: number) =>
      filament(m, role, steps(n / 2, t => deck(side * (start + t * (end - start)), u, h)), width)
    rail('trim', 0, .98, .05, .52, .003)
    rail('trim', .09, .99, .84, .28, .002)
    rail('glow', .28, .84, .006, .18, .0017)
    if (family) {
      // A second luminous line peeks through narrow breaks in the trailing rim.
      // Follow the very same section stations at middle distance.
      rail('trim', .06, .94, .99, .09, .0026)
      if (d.level === 0) {
        for (let j = 0; j < 6; j++) {
          const v = .1 + .127 * j
          filament(m, 'glow', steps(6, t => deck(side * (v + .093 * t), 1, -.08)), .0016)
        }
        // A scalloped reveal runs over the thickest part of each shoulder.
        // Interpolate on the section between its two actual crown vertices.
        for (const start of [.05, .37, .69]) {
          const path = steps(22, t => {
            const f = Math.sin(PI * t) ** 2
            return deck(side * (start + t * .29), .34 + .22 * f, 1 - .32 * f)
          })
          filament(m, 'trim', path, .0021)
        }
      }
    }
    if (d.level === 0) {
      rail('trim', .07, .89, .19, .89, .0015)
      rail('trim', 0, .85, .10, -.39, .0014)
      if (delta) {
        // Shallow swept channels join the three sockets across the belly.
        for (const offset of [0, .018]) {
          const route = (t: number) => deck(side * (.125 + t * .393),
            .285 + offset + .21 * t * t, -.455)
          filament(m, 'trim', steps(24, route), .0025)
          if (!offset) filament(m, 'glow', steps(12, t => {
            const [x, y, z] = route(.14 + .62 * t)
            return [x, y - .0025, z]
          }), .0011)
        }
      }
      for (let j = 0; j < 8; j++) {
        const z = .14 + .035 * j
        filament(m, 'trim', steps(10, t => deck(side * (z + .041 * t), .56 + t * .28, .68 - .4 * t)), .0022)
        filament(m, 'glow', steps(6, t => deck(side * (z + .014 * t), .923, -.384)), .0016)
      }
    }
  }
  return { variant: delta ? 'Eclipse delta' : bow ? 'Sickle wing' : 'Swept chevron', lights,
    glowColour: lightColour, veils: [] }
}

/** Wind the faces of a convex stone away from its centre, including the
 * mirrored pieces facing the other side of a light well. */
function stone(m: CraftMeshes, role: PartRole, vertices: V3[], faces: number[][], bevel: number) {
  const centre: V3 = [0, 0, 0]
  for (const p of vertices) for (let i = 0; i < 3; i++) centre[i] += p[i] / vertices.length
  m.bevelledSolid(role, vertices, faces.map(f => {
    const [a, b, c] = f.map(i => vertices[i])
    return dot(cross(sub(b, a), sub(c, a)), sub(a, centre)) < 0 ? [...f].reverse() : f
  }), bevel)
}

// The face of each sloping sail is split at its centre. The long opening
// exposes a second, differently oriented crystal inside the hollow pyramid.
export const pyramid: ClassBuilder = (m, rng, form, _scale, d, family = 0) => {
  const sides = form === 'tetrahedron' ? 3 : 4
  const double = form === 'bipyramid'
  const tall = form === 'stepped'
  const mantle = family === 1, spire = family === 2, lyre = family === 3
  const height = (.64 + .16 * rng()) * (double ? .72 : tall ? 1.23 : 1)
    * (mantle ? .66 : spire ? 1.34 : lyre ? .91 : 1)
  const slit = (.024 + rng() * .024) * (mantle ? 1.6 : spire ? .64 : lyre ? 2.6 : 1)
  const crown = lyre ? .74 : mantle ? .86 : .96
  const throat = lyre ? .16 : mantle ? .075 : .009
  const angle = PI / sides
  const base = .5 * Math.cos(angle), half = .5 * Math.sin(angle)
  const lightColour = rng() > .45 ? amber : ice
  const lights: CraftLight[] = []
  const core = (size: number, h: number, y: number, role: PartRole) => {
    const verts: V3[] = [[0, y + h, 0], [0, y - h, 0], ...around(sides, a => [size * Math.cos(a), y, size * Math.sin(a)])]
    const faces = Array.from({ length: sides }, (_, i) => [[0, i + 2, 2 + (i + 1) % sides], [1, i + 2, 2 + (i + 1) % sides]]).flat()
    stone(m, role, verts, faces, .04)
  }
  if (!double || d.level !== 2) core(base * .73, height * .47, double ? 0 : height * .17, 'trim')
  core(base * .51, height * .54, double ? 0 : height * .17, 'glow')
  const ridge = lyre ? .19 : spire ? .021 : tall ? .14 : .06
  for (let i = 0; i < sides; i++) {
    const a = i * TAU / sides, c = Math.cos(a), s = Math.sin(a)
    const face = (u: number, y: number, inset = 0): V3 => {
      const x = base * (1 - Math.abs(y)) - inset, z = u * half
      return [c * x - s * z, y * height, s * x + c * z]
    }
    for (const side of [-1, 1]) {
      for (const sign of double ? [1, -1] : [1]) {
        const front = [face(side * .968, sign * .012), face(side * (slit + ridge), sign * .012)]
        if (d.level !== 2) front.push(face(side * slit, sign * .32))
        front.push(face(side * throat, sign * crown))
        // Scale towards the vertical axis so the back stays planar and the
        // stone thins at the apex. The gap at the foot admits light from below.
        const n = front.length, back = front.map(([x, y, z]): V3 => [.80 * x, y, .80 * z])
        const ids = front.map((_, j) => j)
        const edges = ids.map(j => {
          const k = (j + 1) % n
          return [j, k, k + n, j + n]
        })
        stone(m, 'hull', [...front, ...back], [ids, ids.map(j => j + n), ...edges], .037)
        if (d.level !== 2) {
          const line = (y: number) => side * (slit + (throat - slit) * (y - .32) / (crown - .32))
          filament(m, 'glow', steps(5, t => {
            const y = .32 + (crown - .39) * t
            return face(line(y) - side * .004, sign * y, .005)
          }), .0028, 4)
          if (d.level === 0) {
            // A line of thin metal reveals follows the rake of each sail.
            for (const f of [.13, .16, .62]) {
              filament(m, 'trim', steps(8, t => {
                const y = .04 + (crown - .18) * t
                const edge = .968 + (throat - .968) * (y - .012) / (crown - .012)
                return face(side * (family ? edge : .96 - y) * (1 - f) + line(y) * f, sign * y)
              }), .0018)
            }
            for (let j = 0; j < 14; j++) {
              const u = family ? slit + ridge + .03 + j * (.87 - slit - ridge) / 14 : .28 + j * .043
              filament(m, j % 5 === 0 ? 'glow' : 'trim', steps(4, t =>
                face(side * (u + t * .023), sign * .038)), .0021, 4)
            }
          }
        }
      }
    }
    if (family && d.level !== 2) {
      // The thin inner frame is visible edge on through the open light well.
      const path = steps(d.level ? 6 : 22, t => {
        const a = t * PI
        return face((slit + .012) * Math.cos(a), .32 + (crown - .35) * Math.sin(a), .037)
      })
      filament(m, 'trim', path, .008, 6)
      if (!d.level) filament(m, 'glow', path.map(([x, y, z]): V3 => [x + .008 * c, y, z + .008 * s]), .002)
    }
    lights.push(lamp(face(0, .33, .012), lightColour, .021, i / sides))
  }
  const y = height * (double ? -.97 : -.38)
  if (!double) iris(m, d, 0, 0, 0, base * .85)
  return { variant: double ? 'Twin spires' : tall ? 'Cleft obelisk' : sides === 3 ? 'Trihedral beacon' : 'Split pyramid',
    lights, glowColour: lightColour, veils: [], emitter: { position: [0, y, 0], normal: [0, -1, 0], radius: base * .34 } }
}
