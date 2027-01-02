import { Vector3 } from 'three/webgpu'
import { type Floor, type Tissue, v, voice } from './tidalShapes'

const { sin, cos, PI } = Math

import { TIDAL_TOTEMS, GECKO_SIGNS, type TotemSpec, type GeckoSignSpec } from '../caves/tidalProps'
export { TIDAL_TOTEMS, GECKO_SIGNS, type TotemSpec, type GeckoSignSpec } from '../caves/tidalProps'

const WOOD_DARK = 0x4b3b2f
const WOOD_WARM = 0x735943
const WOOD_WEATHERED = 0x5e5244
const SLATE_DARK = 0x262e30

/** Build one tall organic carved glowing gecko totem rooted solidly into `ground`. */
function buildSingleTotem(out: Tissue, glass: Tissue, ground: Floor, sea: number, spec: TotemSpec, idx: number) {
  const baseY = Math.max(sea + 0.08, ground(spec.x, spec.z))
  const footY = baseY - 0.34 // sunk cleanly into terrain/stone so zero floating gaps ever appear
  const H = spec.height
  const dirX = sin(spec.yaw), dirZ = cos(spec.yaw)
  const rightX = dirZ, rightZ = -dirX
  const toPos = (lx: number, ly: number, lz: number) => v(
    spec.x + rightX * lx + dirX * lz,
    footY + ly,
    spec.z + rightZ * lx + dirZ * lz,
  )

  // 1. Carved organic driftwood/basalt column with stacked ceremonial waist indentations.
  const rows = out.sample(18, 10)
  const sides = out.sample(14, 8)
  out.rings(sides, rows, (j, a) => {
    const u = j / (rows - 1)
    const y = u * (H + 0.34)
    // Two stacked carved waist collars + widened weathered base + crowned lantern pedestal.
    const baseFlare = 0.14 * (1 - u) ** 3
    const maskBulge = 0.055 * sin(u * PI * 4.0) ** 2
    const r = (0.28 - 0.09 * u + baseFlare + maskBulge) * (1 + 0.07 * sin(3 * a + idx) + 0.04 * cos(5 * a - u * 4))
    const band = Math.abs(sin(u * PI * 6.0))
    const glowRing = band > 0.92 && u > 0.18 && u < 0.88
    const col = glowRing ? spec.glow : u < 0.22 ? WOOD_DARK : j % 3 === 0 ? WOOD_WARM : WOOD_WEATHERED
    const light = glowRing ? 1.55 : 0.08 + 0.05 * sin(a * 2 + u * 5)
    out.vertex(toPos(r * cos(a), y, r * sin(a)), col, light, glowRing ? voice.snap : voice.moss)
  })

  // 2. Stylized carved gecko-mask faces (two stacked reliefs facing outward along +z local).
  for (const tier of [0.46, 0.72]) {
    const my = tier * (H + 0.34)
    // Curved carved brow arch proud of the totem trunk.
    const brow: Vector3[] = []
    for (let k = -3; k <= 3; k++) {
      const a = k * 0.22
      brow.push(toPos(0.28 * sin(a), my + 0.13 + 0.05 * cos(a * 2), 0.28 * cos(a)))
    }
    out.stem(brow, 0.038, WOOD_WARM, spec.accent, 0.65, voice.moss, 0, 1, 0.75)
    // Glowing carved gecko eyes inset beneath the brow.
    for (const s of [-1, 1]) {
      out.pearl(toPos(s * 0.13, my + 0.04, 0.25), 0.058, spec.glow, 2.25, voice.bass)
    }
    // Carved smiling glyph crescent below the eyes.
    const grin: Vector3[] = []
    for (let k = -2; k <= 2; k++) {
      const a = k * 0.24
      grin.push(toPos(0.24 * sin(a), my - 0.11 + 0.035 * (k * k / 4), 0.25 * cos(a)))
    }
    out.stem(grin, 0.024, spec.accent, spec.glow, 1.35, voice.hat, 0, 1, 0.85)
  }

  // 3. Spiral bioluminescent vine ribbon hugging the carved shaft.
  const spiral: Vector3[] = []
  const sn = out.sample(16, 9)
  for (let j = 0; j <= sn; j++) {
    const u = j / sn
    const ang = idx + u * PI * 3.2
    const r = 0.29 - 0.08 * u
    spiral.push(toPos(r * cos(ang), 0.35 + u * (H - 0.45), r * sin(ang)))
  }
  out.stem(spiral, 0.022, spec.accent, spec.glow, 1.45, voice.snap, 0, 1, 0.6)

  // 4. Crowned glowing lantern orb cradled by curved organic driftwood/coral antlers.
  const topY = H + 0.36
  const lantern = toPos(0, topY + 0.16, 0)
  out.pearl(lantern, 0.21, spec.glow, 2.55, voice.bass)
  // Soft translucent lantern halo shell (strictly above sea on glass tissue!).
  glass.pearl(lantern, 0.34, spec.glow, 1.35, voice.silk, 0.04, 1.08)
  for (let k = 0; k < 3; k++) {
    const a = k * ((2 * PI) / 3) + idx * 0.7
    const horn: Vector3[] = [
      toPos(0.18 * cos(a), topY - 0.18, 0.18 * sin(a)),
      toPos(0.36 * cos(a), topY + 0.14, 0.36 * sin(a)),
      toPos(0.28 * cos(a + 0.24), topY + 0.48, 0.28 * sin(a + 0.24)),
    ]
    out.stem(horn, 0.044, WOOD_WARM, spec.accent, 0.92, voice.moss, 0.03, 1, 0.35)
    out.pearl(horn[2], 0.048, spec.accent, 2.1, voice.hat, 0.04)
  }
}

/** Draw one crisp procedural indecipherable gecko-script glyph (IDs 0..7) as raised
 * glowing 3D geometry strokes mounted on a sign face (zero textures, zero Latin letters). */
function drawGeckoGlyph(
  out: Tissue,
  center: Vector3,
  right: Vector3,
  up: Vector3,
  normal: Vector3,
  glyphId: number,
  scale: number,
  col: number,
) {
  const pt = (gx: number, gy: number) => center.clone()
    .addScaledVector(right, gx * scale)
    .addScaledVector(up, gy * scale)
    .addScaledVector(normal, 0.024)
  const stroke = (pts: readonly [number, number][]) => {
    out.stem(pts.map(([x, y]) => pt(x, y)), 0.015 * (scale / 0.11), col, 0xf2ffff, 2.05, voice.snap, 0, 1, 0.92)
  }
  const dot = (gx: number, gy: number, r = 0.022) => {
    out.pearl(pt(gx, gy), r * (scale / 0.11), col, 2.35, voice.hat)
  }

  switch (glyphId & 7) {
    case 0: // Triple gecko-toe fork + anchor bead
      stroke([[0, -0.75], [0, 0.12], [-0.55, 0.72]])
      stroke([[0, 0.12], [0, 0.82]])
      stroke([[0, 0.12], [0.55, 0.72]])
      dot(0, -0.78, 0.026)
      break
    case 1: { // Coiled gecko-tail spiral
      const pts: [number, number][] = []
      for (let i = 0; i <= 8; i++) {
        const t = i / 8
        const a = t * PI * 2.45
        const r = 0.78 * (1 - 0.72 * t)
        pts.push([r * cos(a), r * sin(a)])
      }
      stroke(pts)
      dot(0.15, 0.05, 0.022)
      break
    }
    case 2: // Double tidal wave chevrons
      stroke([[-0.65, 0.25], [-0.22, 0.65], [0.22, 0.18], [0.65, 0.58]])
      stroke([[-0.65, -0.42], [-0.22, -0.02], [0.22, -0.48], [0.65, -0.08]])
      break
    case 3: { // Moon crescent cradling a glowing pearl
      const arc: [number, number][] = []
      for (let i = 0; i <= 6; i++) {
        const a = -0.55 + (i / 6) * (PI + 1.1)
        arc.push([-0.1 + 0.68 * cos(a), 0.68 * sin(a)])
      }
      stroke(arc)
      dot(0.24, 0, 0.032)
      break
    }
    case 4: // Split-eye diamond + vertical rune spine
      stroke([[0, 0.78], [0.58, 0], [0, -0.78], [-0.58, 0], [0, 0.78]])
      stroke([[0, -0.45], [0, 0.45]])
      dot(0, 0, 0.026)
      break
    case 5: // Sweeping treble-hook + twin rhythm dots
      stroke([[-0.45, -0.68], [-0.45, 0.42], [0.05, 0.75], [0.52, 0.36], [0.18, -0.08]])
      dot(0.35, -0.58, 0.024)
      dot(-0.08, -0.58, 0.020)
      break
    case 6: // Arched brow over three stacked song beads
      stroke([[-0.62, 0.35], [0, 0.75], [0.62, 0.35]])
      dot(-0.36, -0.25, 0.026)
      dot(0, -0.45, 0.028)
      dot(0.36, -0.25, 0.026)
      break
    default: // Branching coral antler glyph
      stroke([[0, -0.75], [0, 0.52]])
      stroke([[0, -0.15], [-0.58, 0.35], [-0.42, 0.75]])
      stroke([[0, 0.08], [0.58, 0.48], [0.46, 0.78]])
      dot(0, 0.76, 0.022)
      break
  }
}

/** Build one cute little carved gecko signboard with glowing indecipherable glyph phrase. */
function buildSingleSign(out: Tissue, ground: Floor, sea: number, spec: GeckoSignSpec, idx: number) {
  const baseY = Math.max(sea + 0.08, ground(spec.x, spec.z))
  const dirX = sin(spec.yaw), dirZ = cos(spec.yaw)
  const right = v(dirZ, 0, -dirX)
  const up = v(0, 1, 0)
  const normal = v(dirX, 0, dirZ)
  const tilt = 0.06 * sin(idx * 2.3)

  // 1. Curved driftwood post planted firmly into the ground.
  const post: Vector3[] = [
    v(spec.x, baseY - 0.25, spec.z),
    v(spec.x + right.x * 0.03 * sin(idx), baseY + spec.height * 0.52, spec.z + right.z * 0.03 * sin(idx)),
    v(spec.x + right.x * tilt, baseY + spec.height, spec.z + right.z * tilt),
  ]
  out.stem(post, 0.062, WOOD_DARK, WOOD_WARM, 0.12, voice.moss, 0, 1, 0.78)
  // Cute tiny glowing cap perched atop the post.
  out.pearl(post[2].clone().add(v(0, 0.05, 0)), 0.055, spec.glow, 1.85, voice.hat)

  // 2. Organic carved driftwood/slate signboard mounted on the post (smooth welded capsule slab).
  const glyphCount = spec.glyphs.length
  const boardHalfW = Math.max(0.42, 0.14 * glyphCount + 0.16)
  const boardHalfH = 0.24
  const boardCenter = post[2].clone().add(v(0, -0.14, 0)).addScaledVector(normal, 0.045)
  const cols = out.sample(16, 10)
  const rows = 5
  out.rings(cols, rows, (j, a) => {
    const u = j / (rows - 1)
    // Closed rounded organic plaque silhouette (no boxy sharp corners).
    const profileR = [0.02, 0.78, 1.0, 0.78, 0.02][j]
    const depth = [-0.045, -0.042, 0.0, 0.042, 0.045][j]
    const edgeWobble = 1 + 0.05 * sin(3 * a + idx) + 0.03 * cos(5 * a)
    const lx = boardHalfW * profileR * cos(a) * edgeWobble
    const ly = boardHalfH * profileR * sin(a) * edgeWobble
    const p = boardCenter.clone()
      .addScaledVector(right, lx)
      .addScaledVector(up, ly)
      .addScaledVector(normal, depth)
    const rim = j === 2
    out.vertex(p, rim ? WOOD_WARM : SLATE_DARK, rim ? 0.16 : 0.06, voice.moss)
  })

  // 3. Crisp glowing indecipherable gecko-script glyphs inscribed across the front face!
  const spacing = (boardHalfW * 1.68) / Math.max(1, glyphCount)
  const glyphScale = Math.min(0.11, spacing * 0.44)
  for (let i = 0; i < glyphCount; i++) {
    const offset = (i - (glyphCount - 1) * 0.5) * spacing
    const gCenter = boardCenter.clone()
      .addScaledVector(right, offset)
      .addScaledVector(up, 0.01 * sin(i * 2.1 + idx))
      .addScaledVector(normal, 0.042)
    drawGeckoGlyph(out, gCenter, right, up, normal, spec.glyphs[i], glyphScale, spec.glow)
  }
}

/** Build all glowing carved gecko totems and indecipherable glyph signposts into the venue tissues. */
export function* totemsAndSigns(out: Tissue, glass: Tissue, ground: Floor, sea: number) {
  for (const [i, totem] of TIDAL_TOTEMS.entries()) {
    buildSingleTotem(out, glass, ground, sea, totem, i)
    if (i % 3 === 2) yield
  }
  for (const [i, sign] of GECKO_SIGNS.entries()) {
    buildSingleSign(out, ground, sea, sign, i)
    if (i % 4 === 3) yield
  }
}
