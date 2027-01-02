/** Three meshes per detail level. Each household shares the same materials
 * and adds no lights or texture samplers. */
import type { SliceStep } from '../../../core/sliced'
import * as THREE from 'three/webgpu'
import { attribute, diffuseColor, float, normalGeometry, positionGeometry, sin, uniform, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { wovenWool } from '../../creatures/glacialFauna/yetiWool'
import { keepsake, shapeSteps } from '../../creatures/keepsakes'
import { randomStream, scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { rockField, FLOOR_LIFT, type CavernPlacement } from '../../terrain/caves/cavernShape'
import { approachLightSteps } from './approachLights'
import { caveAlone, entry, lodge, planInteriorVillage, type InteriorHutPlan, type InteriorPostPlan, type InteriorVillagePlan } from './layout'
import { VISITOR_SIGN } from '../../visitorSign'
import { yetiGlyph } from '../language'
import { bark, Camp, cord, cos, fleece, path, PI, sin as mSin, V } from '../objects/surface'

export { planInteriorVillage, cavernOffsetToHearthLocal } from './layout'

/** Emissive glowing lantern & warm window geometry accumulator (merged into 1 draw call). */
class GlowSurface {
  private positions: number[] = []
  private colors: number[] = []
  private phases: number[] = []
  private indices: number[] = []

  addOrb(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, color: THREE.Color, phase: number, segs = 8, rings = 5) {
    const start = this.positions.length / 3
    for (let j = 0; j <= rings; j++) {
      const v = j / rings, phi = v * PI
      const sp = mSin(phi), cp = cos(phi)
      for (let i = 0; i <= segs; i++) {
        const u = i / segs, th = u * 2 * PI
        this.positions.push(cx + cos(th) * sp * rx, cy + cp * ry, cz + mSin(th) * sp * rz)
        this.colors.push(color.r, color.g, color.b)
        this.phases.push(phase)
      }
    }
    const stride = segs + 1
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < segs; i++) {
        const a = start + j * stride + i, b = a + 1, d = a + stride, e = d + 1
        this.indices.push(a, d, b, b, d, e)
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    g.setAttribute('glowPhase', new THREE.Float32BufferAttribute(this.phases, 1))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

const stoneDark = new THREE.Color(0x555d69)
const stoneFrost = new THREE.Color(0x8ea1b3)
const pineWarm = new THREE.Color(0x7c5339)
const ochre = new THREE.Color(0xc58342)
const berry = new THREE.Color(0x9b4438)
const teal = new THREE.Color(0x3b727d)
const iceCage = new THREE.Color(0x9cd4eb)
const lanternAmber = new THREE.Color(1.0, 0.72, 0.28)
const windowGold = new THREE.Color(1.0, 0.64, 0.22)

/** Transform a hut-local point (x, y, z) into hearth-local coordinates on the cavern floor. */
function hutLocal(hut: InteriorHutPlan, ground: Ground) {
  const cy = cos(hut.yaw), sy = mSin(hut.yaw)
  const sc = hut.scale
  const base = ground(hut.lx, hut.lz) + hut.ledge
  return (x: number, y: number, z: number) => {
    const wx = hut.lx + (x * cy + z * sy) * sc
    const wz = hut.lz + (-x * sy + z * cy) * sc
    return new V(wx, base + y * sc, wz)
  }
}

/** The same open timber frame fits a roundhouse or a weaving shed.
 * Fold the curtains outside the posts. Light comes from inside the room. */
function porch(c: Camp, glow: GlowSurface, hut: InteriorHutPlan, z: number, phase: number) {
  const pt = hutLocal(hut, c.ground)
  const { half, height, beam } = entry
  const top = height + beam, jamb = half + beam
  for (const s of [-1, 1]) {
    c.rod([pt(s * jamb, -.12, z), pt(s * jamb, top, z)], beam, bark)
    c.wool.panel(c.steps(3, 4, 5, 6), 5, (u, v) => {
      const gather = Math.abs(v - .4)
      return pt(s * (jamb + .09 + u * (.1 + .55 * gather)), .05 + v * height, z + .06 * cos(6 * PI * u))
    })
    c.rod([pt(s * jamb, 1.4, z + .09), pt(s * (jamb + .28), 1.4, z + .09)], .035, ochre)
    const at = pt(s * (half + .46), 2.52, z + .18)
    c.rod([pt(s * (half + .46), top, z), at], .021, cord)
    addIceLantern(c, glow, at, .22, phase + s)
  }
  c.rod([pt(-2, top, z), pt(2, top, z)], beam, pineWarm)
  const lamp = pt(0, 2.14, -1.25)
  c.rod([pt(0, 3.76, -1.25), lamp], .021, cord)
  addIceLantern(c, glow, lamp, .31, phase)
}

function buildDomeHut(c: Camp, glow: GlowSurface, hut: InteriorHutPlan, phase: number) {
  const pt = hutLocal(hut, c.ground)
  const { half: R, wall, peak } = lodge.dome
  const segs = c.steps(12, 16, 20, 24)
  const gap = Math.asin((entry.half + entry.beam) / R)
  const front = R * cos(gap)
  const angle = (u: number) => gap + u * (2 * PI - 2 * gap)
  const ring = (a: number, r: number, y: number) => pt(mSin(a) * r, y, cos(a) * r)
  // Straight sides keep the opening shoulder-wide all the way up to the eaves.
  c.wool.panel(segs, 4, (u, v) => ring(angle(u), R + .055 * mSin(PI * v), -.12 + (wall + .12) * v))
  c.frame.panel(segs, 2, (u, v) => ring(angle(u), R + .07, -.16 + v * .62), () => stoneDark)
  for (const y of [.5, 1.25, wall - .16]) c.rod(path(segs, u => ring(angle(u), R + .08, y)), .048, cord)
  const roof = (a: number, v: number) => ring(a, (R + .12) * cos(v * PI / 2), wall + (peak - wall) * mSin(v * PI / 2))
  c.wool.panel(segs, c.steps(3, 4, 5, 7), (u, v) => roof(2 * PI * u, v))
  c.frame.panel(6, 2, (u, v) => ring((2 * u - 1) * gap, R, entry.height + v * (wall - entry.height)), () => pineWarm)
  for (let i = 0; i <= 6; i++) {
    const a = angle(i / 6)
    c.rod([ring(a, R + .04, 0), ...path(6, v => roof(a, v))], .065, bark)
  }
  c.rod(path(12, u => ring(u * 2 * PI, .42, peak)), .095, ochre)
  porch(c, glow, hut, front, phase)

  // Two round glowing ice-parchment windows on the hut flanks framed in timber!
  for (const wSide of [-1, 1]) {
    const wa = wSide * 1.38
    const wx = mSin(wa) * (R + .06), wz = cos(wa) * (R + .06), wy = 1.88
    const nx = mSin(wa), nz = cos(wa)
    const tx = cos(wa), tz = -mSin(wa)
    const winR = 0.29
    // Timber window ring
    c.rod(path(c.steps(6, 8, 10, 12), t => {
      const th = t * 2 * PI
      return pt(wx + tx * cos(th) * winR + nx * 0.06, wy + mSin(th) * winR, wz + tz * cos(th) * winR + nz * 0.06)
    }), 0.042, pineWarm)
    // Glowing warm amber pane
    glow.addOrb(
      pt(wx + nx * 0.05, wy, wz + nz * 0.05).x,
      pt(wx + nx * 0.05, wy, wz + nz * 0.05).y,
      pt(wx + nx * 0.05, wy, wz + nz * 0.05).z,
      winR * 0.82 * hut.scale,
      winR * 0.82 * hut.scale,
      winR * 0.82 * hut.scale,
      windowGold,
      phase + wSide * 1.3,
      6,
      4,
    )
  }

  // 6. Small stacked firewood pile beside the hut entrance (high/mid detail).
  if (c.detail > 0) {
    for (let row = 0; row < 2; row++) {
      const count = 3 - row
      for (let k = 0; k < count; k++) {
        const bx = -2.04 + (k - (count - 1) * 0.5) * 0.19
        const by = 0.10 + row * 0.16
        c.rod([pt(bx, by, 2.03), pt(bx + 0.03, by, 2.64)], 0.085, k % 2 ? bark : pineWarm)
      }
    }
  }
}

/** Cute handcrafted timber A-frame craft hut with stone plinth, woven tapestry gable, glowing doorway & baskets. */
function buildAFrameHut(c: Camp, glow: GlowSurface, hut: InteriorHutPlan, phase: number, glyphLines: ReturnType<typeof yetiGlyph>) {
  const pt = hutLocal(hut, c.ground)
  const { half: hw, depth: hd, peak: ridgeH, wall: wallH } = lodge.aframe

  // 1. Stone foundation plinth along left, right, and back walls.
  for (const side of [-1, 1]) {
    c.frame.panel(c.steps(3, 5, 6, 8), 2, (u, v) => {
      const z = -hd + u * (2 * hd)
      return pt(side * (hw + 0.08 - 0.06 * v), -.16 + v * (wallH + .16), z)
    }, (u, v) => stoneDark.clone().lerp(stoneFrost, 0.15 + 0.5 * v + 0.1 * mSin(9 * u + phase)))
  }

  // 2. Pitched woven-wool A-frame roof slopes with gently sagged cozy rafters.
  const cols = c.steps(4, 6, 8, 10), rows = c.steps(3, 5, 6, 8)
  for (const side of [-1, 1]) {
    c.wool.panel(cols, rows, (u, v) => {
      const z = -hd - 0.18 + u * (2 * hd + 0.36)
      const x = side * ((hw + 0.28) * (1 - v))
      const sag = -0.09 * mSin(PI * v) * mSin(PI * u)
      const y = (wallH - 0.18) + (ridgeH - wallH + 0.18) * v + sag
      return pt(x, y, z)
    })
  }

  // 3. Sturdy crooked-timber A-frame rafters, ridge beam, and lashed cord peak joints.
  for (const zOff of [-hd, 0, hd]) {
    for (const side of [-1, 1]) {
      c.rod([pt(side * (hw + 0.26), wallH - 0.24, zOff), pt(-side * 0.16, ridgeH + 0.26, zOff)], 0.082, bark)
    }
    if (c.detail) c.rod([pt(-0.18, ridgeH - 0.02, zOff), pt(0.18, ridgeH - 0.02, zOff)], 0.095, cord)
  }
  c.rod([pt(0, ridgeH, -hd - 0.34), pt(0, ridgeH, hd + 0.34)], 0.092, pineWarm)

  c.wool.panel(6, 4, (u, v) => pt((2 * u - 1) * hw, -.16 + v * (wallH + .16), -hd))
  for (const side of [-1, 1]) {
    c.wool.panel(3, 4, (u, v) => pt(side * (entry.half + u * (hw - entry.half)), -.16 + v * (wallH + .16), hd))
    c.wool.panel(6, 3, (u, v) => pt((2 * u - 1) * hw * (1 - v), wallH + v * (ridgeH - wallH), side * hd))
  }
  porch(c, glow, hut, hd, phase)
  for (const line of glyphLines) {
    if (line.length < 2) continue
    c.rod(line.map(([gx, gy]) => pt((gx - .5) * 1.1, wallH + gy * .8, hd + .03)), .032, berry)
  }

  // Hanging carved-ice doorway lantern suspended beneath the protruding front ridge beam!
  const lPos = pt(0, ridgeH - 0.42, hd + 0.26)
  c.rod([pt(0, ridgeH, hd + 0.26), lPos.clone().add(new V(0, 0.18, 0))], 0.02, cord)
  addIceLantern(c, glow, lPos, 0.21, phase + 2.2)

  // Cozy woven storage basket & blanket roll sitting beside the doorway.
  if (c.detail > 0) {
    const bx = 1.99, bz = hd + .22
    c.frame.panel(c.steps(6, 8, 10, 12), 3, (u, v) => {
      const a = u * 2 * PI, r = 0.26 + 0.08 * mSin(PI * v)
      return pt(bx + cos(a) * r, -0.04 + v * 0.52, bz + mSin(a) * r)
    }, (_u, v) => cord.clone().multiplyScalar(0.7 + 0.28 * v))
    // Folded ochre wool blanket peeking out the basket rim.
    c.wool.panel(c.steps(5, 6, 8, 8), 2, (u, v) => {
      const a = u * 2 * PI, r = 0.24 * (1 - 0.45 * v)
      return pt(bx + cos(a) * r, 0.46 + 0.14 * mSin(PI * v), bz + mSin(a) * r)
    })
  }
}

/** Faceted glowing carved-ice lantern suspended from a cord or timber arm. */
function addIceLantern(c: Camp, glow: GlowSurface, pos: THREE.Vector3, radius: number, phase: number) {
  // Warm golden-amber glowing inner ember core
  glow.addOrb(pos.x, pos.y, pos.z, radius * 0.72, radius * 0.96, radius * 0.72, lanternAmber, phase, 6, 4)
  // Carved blue-ice / timber lantern cap & base ring
  const segs = c.steps(4, 6, 6, 8)
  for (const dir of [-1, 1]) {
    c.frame.panel(segs, 2, (u, v) => {
      const a = u * 2 * PI
      const r = radius * (1.12 - 0.65 * v)
      return new V(pos.x + cos(a) * r, pos.y + dir * radius * (0.85 + 0.42 * v), pos.z + mSin(a) * r)
    }, (_u, v) => (dir > 0 ? bark : iceCage).clone().multiplyScalar(0.85 + 0.2 * v))
  }
  if (c.detail > 0) {
    for (let k = 0; k < 3; k++) {
      const a = (k * 2 * PI) / 3
      const ox = cos(a) * radius * 0.98, oz = mSin(a) * radius * 0.98
      c.rod([
        new V(pos.x + ox, pos.y - radius * 0.9, pos.z + oz),
        new V(pos.x + ox, pos.y + radius * 0.9, pos.z + oz),
      ], 0.018, iceCage)
    }
  }
}

/** Carved Yeti totem lantern post with stacked rings, crooked lantern arm, and woven welcome banner. */
function buildTotemPost(c: Camp, glow: GlowSurface, post: InteriorPostPlan, phase: number) {
  const bx = post.lx, bz = post.lz
  const by = c.ground(bx, bz)
  const h = post.height
  // Aim crooked lantern arm inward toward the central hearth (0, 0).
  const toHearthLen = Math.hypot(-bx, -bz) || 1
  const ix = -bx / toHearthLen, iz = -bz / toHearthLen

  // Main carved timber post with sculpted totem notches.
  c.frame.panel(c.steps(6, 8, 10, 12), c.steps(4, 6, 8, 10), (u, v) => {
    const a = u * 2 * PI
    const notch = 0.045 * mSin(v * PI * 6)
    const r = (0.24 - 0.06 * v + notch) * (1 + 0.05 * cos(3 * a + phase))
    return new V(bx + cos(a) * r, by - 0.12 + v * h, bz + mSin(a) * r)
  }, (u, v) => {
    const band = Math.floor(v * 5) % 2
    return (band ? pineWarm : bark).clone().lerp(ochre, 0.2 * mSin(v * PI * 4 + u)).multiplyScalar(0.82 + 0.25 * v)
  }, true)

  // Braided cord lashing bands near the top.
  for (const ry of [h * 0.62, h * 0.86]) {
    c.rod(path(c.steps(6, 8, 10, 10), t => {
      const a = t * 2 * PI
      return new V(bx + cos(a) * 0.23, by + ry, bz + mSin(a) * 0.23)
    }), 0.036, cord)
  }

  // Crooked timber lantern arm extending inward toward the plaza/lane with glowing carved-ice lantern!
  const armBase = new V(bx, by + h * 0.84, bz)
  const armTip = new V(bx + ix * 1.15, by + h * 0.92, bz + iz * 1.15)
  const armMid = armBase.clone().lerp(armTip, 0.5).add(new V(0, 0.14, 0))
  c.rod([armBase, armMid, armTip], 0.056, pineWarm)
  const lanternPos = armTip.clone().add(new V(0, -0.52, 0))
  c.rod([armTip, lanternPos.clone().add(new V(0, 0.24, 0))], 0.022, cord)
  addIceLantern(c, glow, lanternPos, 0.28, phase)

  // Hanging woven vertical pennant banner tucked on the post's sheltered side.
  const px = -iz, pz = ix
  c.wool.panel(c.steps(2, 3, 4, 5), c.steps(3, 5, 6, 8), (u, v) => {
    const wOff = (u - 0.5) * 0.52 * (0.45 + 0.55 * v)
    const drape = 0.08 * mSin(PI * v + phase)
    return new V(
      bx + ix * (0.28 + drape) + px * wOff,
      by + h * 0.34 + v * (h * 0.44),
      bz + iz * (0.28 + drape) + pz * wOff,
    )
  })
}

/** Cozy hearth plaza furniture: woven wool rugs, curved carved log benches, stacked firewood & bowls. */
function buildHearthPlaza(c: Camp, plan: InteriorVillagePlan, phase: number, side: number, center = 0) {
  // Local +X = -t, so the deep village flank (away from the main drive lane at t = baseT) is at -side * X!
  const backX = -side

  // 1. Three curved hand-woven wool rugs radiating around the interior campfire (flush on floor).
  const rugAngles = [
    Math.atan2(0, backX),
    Math.atan2(0.85, backX * 0.72),
    Math.atan2(-0.85, backX * 0.72),
  ]
  for (let ri = 0; ri < rugAngles.length; ri++) {
    const baseA = rugAngles[ri]
    const span = 0.72
    const r0 = 2.05, r1 = 3.85
    c.wool.panel(c.steps(4, 6, 8, 10), c.steps(2, 3, 4, 5), (u, v) => {
      const a = baseA + (u - 0.5) * span
      const r = r0 + v * (r1 - r0)
      const x = center + cos(a) * r, z = mSin(a) * r
      return new V(x, c.ground(x, z) + 0.032 + 0.012 * mSin(6 * PI * u + ri), z)
    })
  }

  // 2. Three low carved driftwood hearth benches curving gently outside the rugs (`r = 4.45 m`).
  for (let bi = 0; bi < rugAngles.length; bi++) {
    const baseA = rugAngles[bi]
    const benchPts = path(c.steps(4, 6, 8, 10), t => {
      const a = baseA + (t - 0.5) * 0.52
      const x = center + cos(a) * 4.45, z = mSin(a) * 4.45
      return new V(x, c.ground(x, z) + 0.54, z)
    })
    c.rod(benchPts, 0.21, pineWarm)
    // Two sturdy log legs per bench
    for (const end of [0.18, 0.82]) {
      const a = baseA + (end - 0.5) * 0.52
      const lx = center + cos(a) * 4.45, lz = mSin(a) * 4.45
      c.rod([new V(lx, c.ground(lx, lz) - 0.06, lz), new V(lx, c.ground(lx, lz) + 0.52, lz)], 0.14, bark)
    }
    // Folded woven fleece throw draped across the middle of the bench
    c.wool.panel(c.steps(3, 5, 6, 8), 3, (u, v) => {
      const a = baseA + (u - 0.5) * 0.18
      const rad = 4.45 + (v - 0.5) * 0.56
      const x = center + cos(a) * rad, z = mSin(a) * rad
      const drop = Math.abs(v - 0.5) > 0.3 ? -0.22 : 0.22
      return new V(x, c.ground(x, z) + 0.56 + drop, z)
    })
  }

  // 3. Hand-woven cultural tapestry frames standing gracefully between the 3 hearth-flank huts!
  const glyph = yetiGlyph('visitor', 1272)
  const hearthHuts = plan.huts.filter(h => center ? h.index === 5 || h.index === 6 : h.index <= 2)
    .sort((a, b) => a.lz - b.lz)
  for (let i = 0; i < hearthHuts.length; i++) {
    const a = hearthHuts[i], b = hearthHuts[(i + 1) % hearthHuts.length]
    if (i === hearthHuts.length - 1) continue
    const mx = (a.lx + b.lx) * 0.5, mz = (a.lz + b.lz) * 0.5
    if (Math.hypot(mx - center, mz) < 6.5 ||
      plan.huts.some(h => Math.hypot(h.lx - mx, h.lz - mz) < h.radius + 1.2)) continue
    const len = Math.hypot(mx - center, mz) || 1
    // Face inward toward the hearth
    const nx = (center - mx) / len, nz = -mz / len
    const tx = -nz, tz = nx
    const baseY = c.ground(mx, mz)
    const halfW = 1.15, frameH = 2.95
    // Two vertical timber poles + top crossbar
    for (const sgn of [-1, 1]) {
      c.rod([
        new V(mx + tx * sgn * halfW, baseY - 0.08, mz + tz * sgn * halfW),
        new V(mx + tx * sgn * halfW, baseY + frameH + 0.18, mz + tz * sgn * halfW),
      ], 0.065, bark)
    }
    c.rod([
      new V(mx - tx * (halfW + 0.25), baseY + frameH, mz - tz * (halfW + 0.25)),
      new V(mx + tx * (halfW + 0.25), baseY + frameH, mz + tz * (halfW + 0.25)),
    ], 0.058, pineWarm)
    // Draped woven tapestry banner with Yeti cultural glyphs
    const tapPt = (u: number, v: number, lift = 0) => {
      const wOff = (u - 0.5) * (halfW * 1.82)
      const belly = (0.09 + 0.04 * mSin(4 * PI * u + phase + i)) * mSin(PI * v) + lift
      return new V(
        mx + tx * wOff + nx * belly,
        baseY + 0.45 + v * (frameH - 0.5),
        mz + tz * wOff + nz * belly,
      )
    }
    c.wool.panel(c.steps(4, 6, 8, 10), c.steps(3, 4, 5, 6), (u, v) => tapPt(u, v))
    // Coloured wool accent border stripes + stitched Yeti glyph
    c.rod(path(c.steps(4, 6, 8, 8), u => tapPt(u, 0.12, 0.025)), 0.03, i % 2 ? berry : teal)
    c.rod(path(c.steps(4, 6, 8, 8), u => tapPt(u, 0.88, 0.025)), 0.03, ochre)
    for (const line of glyph) {
      if (line.length < 2) continue
      c.rod(line.map(([gx, gy]) => tapPt(0.18 + gx * 0.64, 0.22 + gy * 0.56, 0.03)), 0.028, bark)
    }
  }
}

/** High overhead braided cord garlands with glowing carved-ice lanterns and colorful pennants (always >= 4.6 m clear!). */
function buildOverheadGarlands(c: Camp, glow: GlowSurface, plan: InteriorVillagePlan, phase: number) {
  const anchors: THREE.Vector3[] = []
  for (const p of plan.posts) {
    if (p.role === 'plaza') anchors.push(new V(p.lx, c.ground(p.lx, p.lz) + p.height - 0.25, p.lz))
  }
  // Connect plaza posts in a glowing high canopy ring & gentle diagonal festoons well above vehicles!
  const pairs: [THREE.Vector3, THREE.Vector3][] = []
  if (anchors.length >= 2) {
    // Sort plaza posts around hearth angle for a clean enclosing canopy loop
    anchors.sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x))
    for (let i = 0; i < (anchors.length === 2 ? 1 : anchors.length); i++) {
      const a = anchors[i], b = anchors[(i + 1) % anchors.length]
      if (a.distanceTo(b) < 28) pairs.push([a, b])
    }
  }
  // Also drape cozy garlands from each hut peak ONLY to a nearby post on the same side (never crossing the central hearth/driveway!).
  for (const hut of plan.huts) {
    const peakH = hut.ledge + lodge[hut.kind].peak * hut.scale
    const peak = new V(hut.lx, c.ground(hut.lx, hut.lz) + peakH, hut.lz)
    let best: THREE.Vector3 | null = null, bestD = 18
    for (const a of anchors) {
      const road = (plan.second.lx - Math.sign(plan.second.lx) * 5.65)
      if ((a.x - road) * (hut.lx - road) <= 0) continue
      const d = a.distanceTo(peak)
      if (d < bestD) { bestD = d; best = a }
    }
    if (best) pairs.push([best, peak])
  }

  const pennantTints = [berry, ochre, teal, fleece]
  for (let pi = 0; pi < pairs.length; pi++) {
    const [a, b] = pairs[pi]
    const span = a.distanceTo(b)
    const sag = Math.min(.74, span * .055)
    const steps = c.steps(6, 10, 12, 16)
    const ropeAt = (t: number) => {
      const p = a.clone().lerp(b, t)
      // Lift slightly toward mid-span when crossing high between posts, then natural catenary sag.
      p.y += -sag * 4 * t * (1 - t)
      return p
    }
    c.rod(path(steps, ropeAt), 0.026, cord)

    // Hang glowing carved-ice lanterns and colorful woven triangular pennants along each festoon!
    const items = Math.max(2, Math.min(9, Math.floor(span / 2.15)))
    for (let k = 1; k <= items; k++) {
      const t = k / (items + 1)
      const p = ropeAt(t)
      if (k % 2 === 1) {
        const lPos = p.clone().add(new V(0, -0.34, 0))
        c.rod([p, lPos.clone().add(new V(0, 0.16, 0))], 0.016, cord)
        addIceLantern(c, glow, lPos, 0.22, phase + pi * 1.7 + k * 0.9)
      } else if (c.detail > 0) {
        // Woven triangular cultural pennant hanging beneath the braided cord
        const prev = ropeAt(Math.max(0, t - 0.04)), next = ropeAt(Math.min(1, t + 0.04))
        const dir = next.sub(prev).normalize()
        const tip = p.clone().add(new V(0, -0.52, 0))
        const left = p.clone().addScaledVector(dir, -0.22)
        const right = p.clone().addScaledVector(dir, 0.22)
        const tint = pennantTints[(pi + k) % pennantTints.length]
        c.frame.panel(2, 2, (u, v) => {
          const top = left.clone().lerp(right, u)
          return tip.clone().lerp(top, v)
        }, (_u, v) => tint.clone().multiplyScalar(0.75 + 0.28 * v))
      }
    }
  }
}

/** Follow the visitor sign on the banners. Fit each stroke to the low
 * wall, skipping a panel entirely where a side passage cuts through. */
function* wallSigns(cave: CavernPlacement) {
  const home = cave.yetiSanctuary!
  const strokes: THREE.Vector3[][] = []
  const sample = { value: 0, skin: 0 }
  for (const side of [-1, 1]) {
    yield
    const scale = side > 0 ? 3.3 : 2.2
    const lines: THREE.Vector3[][] = []
    for (const stroke of VISITOR_SIGN) {
      const line: THREE.Vector3[] = []
      for (const [u, v] of stroke) {
        const z = (.5 - u) * scale * side
        const y = 2.8 + (v - .5) * scale + .035 * mSin(u * 13 + side)
        const wy = home.hearthY + FLOOR_LIFT + y
        let lo = home.hallWide - 4, hi = home.hallWide + 4
        for (let j = 0; j < 9; j++) {
          const d = (lo + hi) / 2
          const field = rockField(cave, home.hearthS + z, home.hallT + side * d, wy, wy + 30, sample)
          if (field.value < 0) lo = d
          else hi = d
        }
        if (Math.abs(lo - home.hallWide) > 3.9) break
        // The smoothed mesh sits just inside the field on the upper arc.
        line.push(new V(home.hearthT - home.hallT - side * (lo - .08), y, z))
      }
      if (line.length === stroke.length) lines.push(line)
    }
    if (lines.length === VISITOR_SIGN.length) strokes.push(...lines)
  }
  return strokes
}

export interface InteriorVillageObjects {
  exterior: THREE.Group
  root: THREE.Group
  plan: InteriorVillagePlan
  stats: { drawCalls: number; triangles: number }
  update(seconds: number, detail: 0 | 1 | 2, night?: number, eye?: THREE.Vector3): void
  dispose(): void
}

/** What the village is made of. None of it hangs on the ground, so a family made again after a brush stroke keeps it (keepsakes.ts). */
function villagePaint(mobile: boolean, secondX: number) {
  // Material 1: Timber, carved totems, Glacial stone plinths, cords, pennants (warmed by interior fireLight).
  const timber = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Yeti cave village timber',
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.91,
  }), mobile)

  // Material 2: Hand-woven Yeti wool domes, rugs, tapestries, curtains (warmed by interior fireLight).
  const wool = wovenWool(mobile, { band: 0.087 })

  // The shared fire lights the close work. Add diffuse reflected warmth
  // on distant walls facing the fire, using the hearth's local coordinates.
  const near = vec3(0, 1.4, 0).sub(positionGeometry)
  const far = vec3(secondX, 1.4, 0).sub(positionGeometry)
  const towardFire = near.dot(near).lessThan(far.dot(far)).select(near, far)
  const bounce = normalGeometry.dot(towardFire.normalize()).abs().mul(.78).add(.22).clamp()
    .div(towardFire.dot(towardFire).mul(.005).add(1))
  wool.emissiveNode = vec3(.63, .29, .115).mul(bounce).mul(diffuseColor.rgb)

  const woolShade = uniform(1)
  timber.colorNode = vec3(woolShade)
  wool.colorNode = (wool.colorNode as THREE.Node<'vec3'>).mul(woolShade)
  const frost = attribute('color', 'vec3')
  const scratch = frost.b.sub(frost.r).max(0).mul(positionGeometry.y.sub(1).clamp())
  timber.emissiveNode = vec3(.63, .29, .115).mul(bounce).mul(diffuseColor.rgb)
    .add(vec3(.09, .155, .24).mul(scratch))

  // Material 3: Warm flickering carved-ice lantern cores & cozy glowing hut window alcoves (0 extra lights/samplers!).
  const glowClock = uniform(0)
  const lanternMat = new THREE.MeshStandardNodeMaterial({
    name: 'Yeti cave ice lanterns',
    side: THREE.DoubleSide,
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.05,
  })
  if (mobile) lanternMat.userData.leanFog = 'fx'
  applyCurve(lanternMat)
  const gPhase = attribute('glowPhase', 'float')
  const gColor = attribute('color', 'vec3')
  const flicker = sin(glowClock.mul(4.1).add(gPhase)).mul(0.09)
    .add(sin(glowClock.mul(7.3).add(gPhase.mul(2.1))).mul(0.05))
    .add(1.0)
  lanternMat.emissiveNode = vec3(gColor).mul(float(2.15)).mul(flicker)
  return { timber, wool, lanternMat, woolShade, glowClock, dispose() { timber.dispose(); wool.dispose(); lanternMat.dispose() } }
}

/** The timber, the wool and the lanterns at each distance. Only the cave decides them, so they outlive a brush stroke outside it. */
export function villageShapeSteps(cavern: CavernPlacement, seed: number, mobile: boolean, ground: Ground): Generator<SliceStep, THREE.BufferGeometry[][]> {
  return shapeSteps('cave village shapes', [caveAlone(cavern), seed, mobile], ground, () => makeVillageShapes(cavern, seed, mobile, ground), levels => levels.flat())
}

function* makeVillageShapes(cavern: CavernPlacement, seed: number, mobile: boolean, ground: Ground): Generator<SliceStep, THREE.BufferGeometry[][]> {
  const plan = planInteriorVillage(cavern)
  if (!plan || !cavern.yetiSanctuary) return []
  const phase = 2 * PI * randomStream(seed ^ 0x1272)()
  const glyphLines = yetiGlyph('visitor', seed ^ 0x1272)
  const signs = yield* wallSigns(cavern)
  const scoredIce = new THREE.Color(0x81a2bc)
  // Build every distance before the covered draw, including hidden huts.
  const levels: THREE.BufferGeometry[][] = []
  for (const detail of [0, 1, 2] as const) {
    yield
    const c = new Camp(ground, detail, mobile, phase)
    const glow = new GlowSurface()
    for (const hut of plan.huts) {
      if (hut.kind === 'aframe' && detail > 0) {
        // Dry wool on a rack along the outside wall, clear of the entrance.
        const pt = hutLocal(hut, ground)
        for (const z of [-1.38, 1.38]) c.rod([pt(-2.78, -.1, z), pt(-2.78, 2, z)], .062, bark)
        c.rod([pt(-2.78, 1.89, -1.5), pt(-2.78, 1.89, 1.5)], .062, pineWarm)
        for (let i = 0; i < 4; i++) {
          c.wool.panel(3, 4, (u, v) => pt(-2.82 - .09 * mSin(PI * v) + .04 * cos(2 * PI * u),
            1.94 - v * (1 + .21 * (i % 2)), -1.27 + i * .65 + u * .56))
        }
      }
      if (hut.kind === 'dome') buildDomeHut(c, glow, hut, phase + hut.index * 1.13)
      else buildAFrameHut(c, glow, hut, phase + hut.index * 1.37, glyphLines)
      yield
    }
    for (let i = 0; i < plan.posts.length; i++) {
      buildTotemPost(c, glow, plan.posts[i], phase + i * 0.93)
    }
    yield
    buildHearthPlaza(c, plan, phase, cavern.yetiSanctuary.side)
    buildHearthPlaza(c, plan, phase + PI, -cavern.yetiSanctuary.side, plan.second.lx)
    yield
    buildOverheadGarlands(c, glow, plan, phase)
    yield
    for (const line of signs) c.rod(line, .04, scoredIce)
    yield
    const frame = yield* c.frame.geometrySteps()
    yield
    const woven = c.wool.geometry()
    yield
    levels.push([frame, woven, glow.geometry()])
  }
  return levels
}

export function* interiorVillageSteps(
  cavern: CavernPlacement,
  seed: number,
  mobile: boolean,
  ground: Ground,
  heightAt?: (x: number, z: number) => number,
): Generator<SliceStep, InteriorVillageObjects | null> {
  const plan = planInteriorVillage(cavern)
  if (!plan || !cavern.yetiSanctuary) return null

  const root = new THREE.Group()
  root.name = 'Yeti interior cave village'

  const paint = keepsake('cave village', () => villagePaint(mobile, plan.second.lx), plan.second.lx), { timber, wool, lanternMat, woolShade, glowClock } = paint

  // The lanterns on the bank must remain visible when the cave is hidden.
  const exterior = new THREE.Group()
  exterior.name = 'Snow approach'
  const bank = heightAt && cavern.yetiSanctuary.snowApproach
    ? yield* approachLightSteps(exterior, cavern, seed, mobile, heightAt)
    : null

  const labels = ['timber', 'wool', 'lanterns'] as const, paints = [timber, wool, lanternMat]
  const levels: THREE.Mesh[][] = []
  for (const [detail, shapes] of (yield* villageShapeSteps(cavern, seed, mobile, ground)).entries()) {
    const meshes = shapes.map((shape, i) => new THREE.Mesh(shape, paints[i]))
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i]
      m.name = `Yeti cave village ${labels[i]} ${detail}`
      m.visible = detail === 0
      m.castShadow = false
      m.receiveShadow = !mobile && i < 2
      root.add(m)
    }
    levels.push(meshes)
  }

  const nearTris = levels[2].reduce((sum, m) => sum + (m.geometry.index?.count ?? 0) / 3, 0)
  let shown: 0 | 1 | 2 = 0

  return {
    root, exterior,
    plan,
    stats: { drawCalls: 3, triangles: Math.round(nearTris) },
    update(seconds: number, detail: 0 | 1 | 2, night = 1, eye?: THREE.Vector3) {
      bank?.update(seconds, night, eye)
      woolShade.value = .33 + .67 * night
      glowClock.value = seconds % 4096
      if (shown === detail) return
      for (const m of levels[shown]) m.visible = false
      for (const m of levels[detail]) m.visible = true
      shown = detail
    },
    dispose() {
      bank?.dispose()
      exterior.removeFromParent()
      for (const mesh of exterior.children) if (mesh instanceof THREE.Mesh) mesh.geometry.dispose()
      exterior.clear()
      root.removeFromParent()
      for (const meshes of levels) for (const m of meshes) m.geometry.dispose()
      root.clear()
      paint.dispose()
    },
  }
}
