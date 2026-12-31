import type { Vector3 } from 'three/webgpu'
import { archHeight, buildTidalStone, club } from '../caves/tidalClub'
import { bracket, v, voice, type Floor, type Tissue, type Surface } from './tidalShapes'

const { sin, cos, PI } = Math
const light = [0x26faff, 0xff5a7e, 0xa478ff, 0xffc145]
const warmStone = [0x4c4a42, 0x5c584c, 0x424d44, 0x696050, 0x3b443e]

/** Natural alcove crystal clusters (distinct colorway per alcove, organic rock-seated bases). */
function prism(out: Tissue, p: ReturnType<typeof v>, r: number, h: number, col: number, lean: number) {
  out.rings(6, 5, (j, a) => {
    const f = [0, 0.13, 0.68, 0.83, 1][j], w = r * [0.28, 0.94, 1, 0.68, 0.006][j]
    const hot = sin(a * 2 + lean) > 0.3
    out.vertex(
      v(p.x + lean * f + w * cos(a), p.y + h * f, p.z + Math.sign(h) * w * sin(a)),
      j === 4 ? 0xfaffff : col,
      (hot ? 1 : 0.47) * [0.13, 0.34, 0.76, 1.48, 2.45][j],
      voice.bass,
    )
  })
}

/** Asymmetric natural alcove stone-and-crystal formations tailored to each alcove's theme
 * (replaces the old symmetric circular ring of identical shale pillars). */
function* alcovePillars(out: Tissue, sea: number) {
  const formations: readonly { x: number; z: number; h: number; col: number; accent: number; r: number }[] = [
    // Waterfall Grotto: cool emerald-aqua mossy rock columns framing the plunge pool.
    { x: -14.8, z: -5.4, h: 6.4, col: 0x26faff, accent: 0x64ffbe, r: 0.62 },
    { x: -7.8, z: -13.2, h: 7.2, col: 0x3ee8ff, accent: 0x7ef5c4, r: 0.66 },
    // Crystal Lounge: tall dreamy violet-cyan crystal spires.
    { x: 13.8, z: -8.6, h: 6.8, col: 0xa478ff, accent: 0x45e8ff, r: 0.58 },
    { x: 7.4, z: -14.4, h: 7.4, col: 0xc28cff, accent: 0x26faff, r: 0.62 },
    // Totem Shrine: warm amber-gold mossy basalt outcrops flanking the sanctuary.
    { x: 16.4, z: -1.6, h: 5.8, col: 0xffc145, accent: 0xff7b54, r: 0.56 },
    { x: 15.8, z: 4.8, h: 5.4, col: 0xffa838, accent: 0x72f29c, r: 0.54 },
    // Tidewater Cove: sea-washed coastal rock spire with warm coral glow.
    { x: -14.2, z: 4.8, h: 5.6, col: 0xff6e7f, accent: 0x3be6d8, r: 0.60 },
  ]
  for (const [i, f] of formations.entries()) {
    const a = Math.atan2(-f.z, -f.x)
    out.rings(out.sample(24, 14), 12, (j, t) => {
      const u = j / 11
      const r = f.r + 0.22 * (2 * u - 1) ** 6 + 0.06 * cos(5 * t + u * 2) + 0.03 * sin(9 * t - u * 3)
      out.vertex(v(f.x + r * cos(t), sea + 0.72 + (f.h - 0.2) * u, f.z + r * sin(t)), warmStone[(i + j) % 5], 0.14, voice.moss)
    })
    for (let k = 0; k < 5; k++) {
      const path = []
      for (let j = 0; j <= 10; j++) {
        const t = a + k * 1.24 + 0.11 * sin(1.3 * j + i + k) + 0.015 * j
        const r = f.r + 0.04 + 0.21 * ((j - 5) * 0.2) ** 6
        path.push(v(f.x + r * cos(t), sea + 0.9 + (f.h - 0.35) * (j / 10), f.z + r * sin(t)))
      }
      out.stem(path, k % 2 ? 0.03 : 0.052, f.col, f.accent, 1.55, voice.snap, 0, 1, 0.45)
      if (k % 2 === 1) prism(out, path[3 + (k % 4)], 0.16, 0.85, f.col, 0.22 * cos(k))
    }
    const p = v(f.x + 0.48 * cos(a), sea + 2.8, f.z + 0.48 * sin(a))
    bracket(out, p, 0.58, 0.34, 0.56, voice.hat, true)
    yield
  }
}

/** Welcoming exterior coastal mouth decorations: hanging bioluminescent vines,
 * glowing sea-lantern garlands along the cliff arch brow, and mossy beach markers (#1690 Wave 1). */
function* coastalExteriorDecor(
  out: Tissue,
  glass: Tissue,
  mouthRoof: readonly Surface[],
  ground: Floor,
  sea: number,
) {
  // 1. Draping bioluminescent vines & lantern pearls hanging naturally from the wide cave mouth brow
  //    (kept strictly above y = sea + 4.8 m so even the tallest vehicle clears with meters to spare).
  const browAnchors: Vector3[] = mouthRoof.length >= 4
    ? mouthRoof.map(m => m.point)
    : Array.from({ length: 9 }, (_, i) => {
        const x = -9.6 + i * 2.4
        return v(x, sea + Math.max(5.8, archHeight(x) + 0.4), club.archZ + 1.2 + 0.6 * cos(i))
      })

  for (const [i, anchor] of browAnchors.entries()) {
    const col = light[i % 4]
    // Keep hanging tips strictly >= sea + 4.8 m (well above CLEAR_LANE_TOP = 3.15 m + deck 0.84 m).
    const maxDrop = Math.max(0.65, Math.min(2.2, anchor.y - (sea + 4.85)))
    for (let strand = 0; strand < (out.near ? 3 : 2); strand++) {
      const dx = (strand - 1) * 0.46 + 0.15 * sin(i * 3 + strand)
      const dz = 0.35 * cos(i * 2.1 + strand)
      const drop = maxDrop * (0.58 + 0.42 * ((i + strand) % 3) / 2)
      const path = Array.from({ length: 6 }, (_, j) => {
        const u = j / 5
        return v(
          anchor.x + dx + 0.14 * sin(u * 4 + i + strand),
          anchor.y - drop * u,
          anchor.z + dz + 0.12 * cos(u * 3 - strand),
        )
      })
      out.stem(path, 0.032, 0x3b6e42, 0x7ef27a, 0.52, voice.moss, 0.14, 1, 0.42)
      glass.stem(path, 0.022, 0x62f5d8, col, 1.05, voice.silk, 0.16, 0.62, 0.5)
      // Glowing lantern pearl at each hanging vine tip.
      const tip = path[path.length - 1]
      out.pearl(tip, 0.088 + 0.024 * (strand % 2), col, 2.25, voice.silk, 0.16, 1.25)
    }
    if (i % 3 === 0) yield
  }

  // 2. Lush bioluminescent moss pillows & warm glowing beach marker stones lining the outer
  //    coastal beach approach along the dry entrance flanks (z = +15..+31, clear of the drive lane).
  const beachFlanks: readonly [number, number, number][] = [
    [11.6, 16.5, 0], [11.8, 21.0, 1], [12.1, 25.5, 2], [11.5, 29.8, 3],
    [2.6, 18.2, 2], [2.4, 23.6, 0], [2.8, 28.4, 1],
    [-11.6, 15.2, 0], [-12.2, 19.8, 3],
  ]
  for (const [bx, bz, ci] of beachFlanks) {
    const gy = Math.max(sea + 0.18, ground(bx, bz))
    const base = v(bx, gy, bz)
    const col = light[ci % 4]
    // Warm glowing moss cushion + crystal lantern bud marking the dry coastal entry from afar.
    out.pearl(base.clone().add(v(0, 0.12, 0)), 0.46, 0x4c7e46, 0.42, voice.moss, 0, 0.58)
    prism(out, base.clone().add(v(0.12 * sin(bz), 0.14, 0.1 * cos(bx))), 0.18, 0.82 + 0.25 * (ci % 2), col, 0.14 * sin(bx))
    prism(out, base.clone().add(v(-0.18, 0.10, 0.14)), 0.12, 0.54, light[(ci + 2) % 4], -0.12)
  }
  yield
}

/** Soft steeply downward-angled cathedral ceiling light shafts illuminating the stage and
 * alcoves with warm atmospheric rays (no harsh horizontal crisscrossing laser lines). */
function* shafts(out: Tissue, glass: Tissue, roof: readonly Surface[], sea: number) {
  const n = glass.sample(8, 5)
  for (let i = 0; i < n && roof.length; i++) {
    const p = roof[Math.floor((i * roof.length) / n)].point
    const col = light[i % 4]
    const top = p.clone()
    top.y -= 0.78
    prism(out, p, 0.22, -0.78, col, 0.05)
    prism(out, p, 0.12, -0.58, col, 0.24)
    // Angle gently downward near the ceiling crystal's own alcove/stage footprint.
    const target = v(
      p.x * 0.78 + 1.1 * sin(i * 2.1),
      sea + 1.15,
      p.z * 0.78 + 1.1 * cos(i * 1.7),
    )
    for (const [w, intensity, alpha, flare] of [[0.038, 1.45, 0.34, 1.85], [0.14, 0.92, 0.13, 3.2], [0.34, 0.65, 0.055, 4.6]]) {
      const foot = target.clone()
      foot.y = Math.max(foot.y, sea + w * flare + 0.12)
      const axis = foot.clone().sub(top).normalize()
      const across = v(0, 1, 0).cross(axis).normalize(), along = across.clone().cross(axis)
      glass.rings(8, 2, (j, t) => {
        const r = j ? w * flare : w
        const pt = (j ? foot : top).clone().addScaledVector(across, r * cos(t)).addScaledVector(along, r * sin(t))
        glass.vertex(pt, col, intensity, voice.beam, j * 0.28, alpha)
      })
    }
    yield
  }
}

/** Soft layered bioluminescent cavern haze drifting over the water channel and alcoves. */
function* vapour(glass: Tissue, sea: number) {
  const pockets: readonly [number, number, number, number][] = [
    [-10.4, -7.8, 3.8, 0x3bf2ff], // Waterfall Grotto mist aura
    [12.4, 1.4, 3.4, 0xffbe55],   // Totem Shrine warm glow
    [9.4, -9.8, 3.6, 0xb284ff],   // Crystal Lounge violet mist
    [-9.2, 7.2, 4.2, 0x45f2d4],   // Tidewater Cove ocean haze
    [-2.5, 4.5, 4.5, 0x26faff],   // Incoming ocean channel mist
    [0.0, -3.8, 4.0, 0xff5a7e],   // DJ sanctuary haze
  ]
  for (const [k, [cx, cz, rad, col]] of pockets.entries()) {
    const base = sea + 0.24 + (k % 2) * 0.32
    const n = glass.sample(20, 12)
    glass.rings(n, 5, (j, a) => {
      const r = rad + sin(a * 2 + k) * 0.55 + 0.28 * cos(4 * a)
      const rise = (0.85 + 0.24 * sin(a * 3 + k)) * j * 0.28
      const mist = sin(j * PI * 0.25) * (0.45 + 0.55 * Math.abs(sin(a)))
      glass.vertex(v(cx + r * sin(a), base + rise, cz + r * cos(a)), col, 0.84, voice.mist, 0.30, mist * 0.38)
    })
    yield
  }
}

export function* canopy(
  out: Tissue,
  glass: Tissue,
  roof: readonly Surface[],
  mouthRoof: readonly Surface[],
  ground: Floor,
  sea: number,
) {
  // 1. Sculpted organic natural coastal stone terraces, ledges, dry beach entrance causeway,
  //    and mouth rock ribs with 100% smooth welded vertex normals (replaces v2 blue boxes!).
  const stone = buildTidalStone(out.near)
  out.addIndexed(stone.vertices, stone.indices, stone.colors, stone.glow, stone.voiceKind, sea)
  yield

  // 2. Natural bioluminescent crystal cluster behind the DJ turntables (warm organic framing).
  for (const s of [-1, 1]) {
    for (let k = 0; k < 5; k++) {
      const p = v(s * (0.24 + k * 0.52), sea + 0.84, -6.22 + 0.095 * k)
      prism(out, p, 0.26, 2.55 + 1.45 * cos(0.81 * k) ** 2, light[(k + (s > 0 ? 2 : 0)) % 4], s * 0.28)
    }
  }

  // 3. Overhead crystal lens focusing soft light behind the DJ performers.
  const lens = roof.find(({ point }) => Math.abs(point.x) < 0.15 && Math.abs(point.z + 5.84) < 0.15)
  if (lens) {
    const p = lens.point
    for (let k = 0; k < 9; k++) {
      const a = (2 * PI * k) / 9
      prism(out, v(p.x + 0.51 * cos(a), p.y + 0.16, p.z + 0.44 * sin(a)), 0.27, -0.94 - 0.32 * sin(k * 3.42), 0x65faff, -0.25 * cos(a))
    }
    glass.stem([p, v(0, sea + 3.22, -5.86)], 0.42, 0xa3fff8, 0x73f9ff, 1.25, voice.beam, 0, 0.22, 2.08)
  }

  yield* alcovePillars(out, sea)
  yield* coastalExteriorDecor(out, glass, mouthRoof, ground, sea)
  yield* shafts(out, glass, roof, sea)
  yield* vapour(glass, sea)
}
