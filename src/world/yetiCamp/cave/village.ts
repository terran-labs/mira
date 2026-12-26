/** Three meshes per detail level. Each household shares the same materials
 * and adds no lights or texture samplers. */
import type { SliceStep } from '../../../core/sliced'
import * as THREE from 'three/webgpu'
import { attribute, diffuseColor, float, normalGeometry, positionGeometry, sin, uniform, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { wovenWool } from '../../creatures/glacialFauna/yetiWool'
import { randomStream, scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import { centreline, floorAt, rockField, FLOOR_LIFT, type CavernPlacement, toWorld } from '../../terrain/caves/cavernShape'
import { approachPosts, cavernOffsetToHearthLocal, planInteriorVillage, type InteriorHutPlan, type InteriorPostPlan, type InteriorVillagePlan } from './layout'
import { VISITOR_SIGN } from '../../visitorSign'
import { yetiGlyph } from '../language'
import { ash, bark, Camp, cord, cos, fleece, path, PI, sin as mSin, V } from '../objects/surface'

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

  addQuad(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, color: THREE.Color, phase: number) {
    const s = this.positions.length / 3
    for (const p of [p0, p1, p2, p3]) {
      this.positions.push(p.x, p.y, p.z)
      this.colors.push(color.r, color.g, color.b)
      this.phases.push(phase)
    }
    this.indices.push(s, s + 1, s + 2, s, s + 2, s + 3)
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

/** Cute handcrafted round timber-and-wool Yeti dome hut with stone ring, lashed ribs, doorway curtain, glowing windows & firewood. */
function buildDomeHut(c: Camp, glow: GlowSurface, hut: InteriorHutPlan, phase: number) {
  const pt = hutLocal(hut, c.ground)
  const R = 2.15, H = 2.65
  const segs = c.steps(10, 14, 16, 22), rows = c.steps(4, 6, 7, 10)

  // 1. Sculpted Glacial river-stone foundation ring grounding the hut cleanly to the cavern floor.
  const stones = c.steps(8, 10, 12, 14)
  for (let i = 0; i < stones; i++) {
    const a = (i / stones) * 2 * PI
    // Leave open doorway step facing +Z (around angle = PI/2 in sin/cos where z = cos(a), x = sin(a))
    const doorGap = Math.abs(Math.atan2(mSin(a), cos(a)))
    if (doorGap < 0.42) continue
    const sx = mSin(a) * (R + 0.04), sz = cos(a) * (R + 0.04)
    const sr = 0.28 + 0.06 * mSin(i * 3.1 + phase), sh = 0.34 + 0.08 * cos(i * 2.3 + phase)
    c.frame.panel(c.steps(5, 6, 6, 8), c.steps(3, 4, 4, 5), (u, v) => {
      const th = u * 2 * PI, ph = (v - 0.5) * PI
      const rx = cos(ph) * sr * (1.1 + 0.15 * mSin(3 * th + i))
      return pt(sx + cos(th) * rx, sh * 0.42 + mSin(ph) * sh * 0.55 - 0.08, sz + mSin(th) * rx)
    }, (_u, v) => stoneDark.clone().lerp(stoneFrost, 0.2 + 0.55 * v), true)
  }

  // 2. Cozy woven-wool dome shell (with doorway arch cut cleanly in front +Z!).
  const domePt = (u: number, v: number) => {
    // Wrap from right doorway jamb (+0.34 rad) all the way around back to left jamb (2*PI - 0.34 rad)
    const a = 0.34 + u * (2 * PI - 0.68)
    const elev = v * (PI * 0.48)
    const bell = R * cos(elev) * (1 + 0.04 * mSin(6 * a + phase) * (1 - v))
    const y = 0.22 + H * mSin(elev)
    return pt(mSin(a) * bell, y, cos(a) * bell)
  }
  c.wool.panel(segs, rows, domePt)

  // Lower dark wool/hide skirt band protecting the base from cave frost.
  c.frame.panel(segs, c.steps(1, 2, 2, 3), (u, v) => {
    const a = 0.34 + u * (2 * PI - 0.68)
    const r = (R + 0.03) * (1 - 0.04 * v)
    return pt(mSin(a) * r, -0.06 + v * 0.46, cos(a) * r)
  }, (u, v) => ash.clone().multiplyScalar(0.55 + 0.35 * v + 0.08 * mSin(8 * PI * u + phase)))

  // Warm timber smoke-ring crown cap at apex of dome.
  c.rod(path(c.steps(8, 10, 12, 14), t => {
    const a = t * 2 * PI
    return pt(mSin(a) * 0.42, H + 0.12, cos(a) * 0.42)
  }), 0.075, bark)
  // Cute peaked wool cap perched over the crown ring.
  c.frame.panel(c.steps(6, 8, 10, 12), 2, (u, v) => {
    const a = u * 2 * PI
    const r = 0.52 * (1 - v * 0.92)
    return pt(mSin(a) * r, H + 0.10 + v * 0.42, cos(a) * r)
  }, (_u, v) => bark.clone().lerp(ochre, 0.35 * v))

  // 3. Curved bent-timber structural rib cage & braided cord bindings.
  const ribCount = c.detail === 0 ? 4 : 6
  for (let r = 0; r < ribCount; r++) {
    const a = 0.34 + (r / (ribCount - 1)) * (2 * PI - 0.68)
    c.rod(path(c.steps(4, 6, 7, 9), t => {
      const elev = t * (PI * 0.48)
      const rad = (R + 0.04) * cos(elev)
      return pt(mSin(a) * rad, 0.05 + H * mSin(elev), cos(a) * rad)
    }), 0.062, bark)
  }
  // Horizontal braided cord hoop wrapping the middle waist of the dome.
  c.rod(path(segs, u => {
    const a = 0.34 + u * (2 * PI - 0.68)
    return pt(mSin(a) * (R * 0.89 + 0.04), 1.38, cos(a) * (R * 0.89 + 0.04))
  }), 0.038, cord)

  // 4. Arched timber entrance porch, gathered wool doorway curtain & cozy glowing doorway interior!
  const archPts = path(c.steps(6, 8, 10, 12), u => {
    const a = PI * u
    return pt(-0.74 * cos(a), -0.05 + 1.82 * mSin(a), R + 0.24)
  })
  c.rod(archPts, 0.088, pineWarm)
  // Short porch roof awning linking the front arch back into the dome.
  c.wool.panel(c.steps(4, 6, 8, 10), 2, (u, v) => {
    const a = PI * (0.12 + 0.76 * u)
    return pt(-0.78 * cos(a), 0.1 + 1.88 * mSin(a) + 0.18 * (1 - v), R - 0.32 + 0.58 * v)
  })
  // Gathered doorway curtain tied to one side.
  c.wool.panel(c.steps(3, 4, 5, 6), c.steps(3, 4, 5, 6), (u, v) => {
    const topX = 0.15 + 0.54 * u
    const gather = Math.abs(v - 0.38) / 0.62
    const x = 0.66 + (topX - 0.66) * (0.45 + 0.55 * gather)
    const y = 0.06 + v * 1.62
    return pt(x, y, R + 0.14 + 0.06 * mSin(PI * v))
  })
  // Warm amber firelight spilling gently from inside the cozy hut doorway!
  glow.addQuad(
    pt(-0.56, 0.08, R - 0.22),
    pt(0.46, 0.08, R - 0.22),
    pt(0.42, 1.48, R - 0.22),
    pt(-0.52, 1.48, R - 0.22),
    windowGold,
    phase + 0.4,
  )

  // 5. Two cute round glowing ice-parchment windows on the hut flanks framed in timber!
  for (const wSide of [-1, 1]) {
    const wa = wSide * 1.38
    const wx = mSin(wa) * (R * 0.92), wz = cos(wa) * (R * 0.92), wy = 1.16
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
        const bx = -1.55 + (k - (count - 1) * 0.5) * 0.19
        const by = 0.10 + row * 0.16
        c.rod([pt(bx, by, R - 0.45), pt(bx + 0.03, by, R + 0.25)], 0.085, k % 2 ? bark : pineWarm)
      }
    }
  }
}

/** Cute handcrafted timber A-frame craft hut with stone plinth, woven tapestry gable, glowing doorway & baskets. */
function buildAFrameHut(c: Camp, glow: GlowSurface, hut: InteriorHutPlan, phase: number, glyphLines: ReturnType<typeof yetiGlyph>) {
  const pt = hutLocal(hut, c.ground)
  const hw = 1.65, hd = 1.45, ridgeH = 2.85, wallH = 0.72

  // 1. Stone foundation plinth along left, right, and back walls.
  for (const side of [-1, 1]) {
    c.frame.panel(c.steps(3, 5, 6, 8), 2, (u, v) => {
      const z = -hd + u * (2 * hd)
      return pt(side * (hw + 0.08 - 0.06 * v), -0.08 + v * wallH, z)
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

  // Back wall enclosed in weathered timber + wool insulation.
  c.frame.panel(c.steps(4, 6, 8, 10), c.steps(3, 4, 5, 6), (u, v) => {
    const x = (u - 0.5) * 2 * hw * (1 - v * 0.95)
    const y = -0.06 + v * ridgeH
    return pt(x, y, -hd)
  }, (u, v) => pineWarm.clone().multiplyScalar(0.55 + 0.35 * v + 0.08 * mSin(12 * u + phase)))

  // Front gable banner bearing stitched Yeti glyph above the open glowing doorway!
  c.wool.panel(c.steps(4, 6, 7, 8), 3, (u, v) => {
    const y = 1.65 + v * (ridgeH - 1.72)
    const halfSpan = hw * Math.max(0.08, 1 - (y - wallH + 0.18) / (ridgeH - wallH + 0.2))
    return pt((u - 0.5) * 2 * halfSpan, y, hd - 0.02)
  })
  for (const line of glyphLines) {
    if (line.length < 2) continue
    const pts = line.map(([gx, gy]) => pt((gx - 0.5) * 0.95, 1.78 + gy * 0.72, hd + 0.03))
    c.rod(pts, 0.026, berry)
  }

  // Front doorway timber posts + warm glowing cozy hearth interior + hanging entrance lantern!
  for (const side of [-1, 1]) {
    c.rod([pt(side * 0.68, -0.06, hd), pt(side * 0.68, 1.68, hd)], 0.075, bark)
  }
  c.rod([pt(-0.82, 1.66, hd + 0.03), pt(0.82, 1.66, hd + 0.03)], 0.072, pineWarm)
  glow.addQuad(
    pt(-0.62, 0.04, hd - 0.18),
    pt(0.62, 0.04, hd - 0.18),
    pt(0.62, 1.58, hd - 0.18),
    pt(-0.62, 1.58, hd - 0.18),
    windowGold,
    phase + 1.1,
  )

  // Hanging carved-ice doorway lantern suspended beneath the protruding front ridge beam!
  const lPos = pt(0, ridgeH - 0.42, hd + 0.26)
  c.rod([pt(0, ridgeH, hd + 0.26), lPos.clone().add(new V(0, 0.18, 0))], 0.02, cord)
  addIceLantern(c, glow, lPos, 0.21, phase + 2.2)

  // Cozy woven storage basket & blanket roll sitting beside the doorway.
  if (c.detail > 0) {
    const bx = 1.25, bz = hd + 0.28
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
function buildHearthPlaza(c: Camp, plan: InteriorVillagePlan, phase: number, side: 1 | -1) {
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
      const x = cos(a) * r, z = mSin(a) * r
      return new V(x, c.ground(x, z) + 0.032 + 0.012 * mSin(6 * PI * u + ri), z)
    })
  }

  // 2. Three low carved driftwood hearth benches curving gently outside the rugs (`r = 4.45 m`).
  for (let bi = 0; bi < rugAngles.length; bi++) {
    const baseA = rugAngles[bi]
    const benchPts = path(c.steps(4, 6, 8, 10), t => {
      const a = baseA + (t - 0.5) * 0.52
      const x = cos(a) * 4.45, z = mSin(a) * 4.45
      return new V(x, c.ground(x, z) + 0.54, z)
    })
    c.rod(benchPts, 0.21, pineWarm)
    // Two sturdy log legs per bench
    for (const end of [0.18, 0.82]) {
      const a = baseA + (end - 0.5) * 0.52
      const lx = cos(a) * 4.45, lz = mSin(a) * 4.45
      c.rod([new V(lx, c.ground(lx, lz) - 0.06, lz), new V(lx, c.ground(lx, lz) + 0.52, lz)], 0.14, bark)
    }
    // Folded woven fleece throw draped across the middle of the bench
    c.wool.panel(c.steps(3, 5, 6, 8), 3, (u, v) => {
      const a = baseA + (u - 0.5) * 0.18
      const rad = 4.45 + (v - 0.5) * 0.56
      const x = cos(a) * rad, z = mSin(a) * rad
      const drop = Math.abs(v - 0.5) > 0.3 ? -0.22 : 0.22
      return new V(x, c.ground(x, z) + 0.56 + drop, z)
    })
  }

  // 3. Hand-woven cultural tapestry frames standing gracefully between the 3 hearth-flank huts!
  const glyph = yetiGlyph('visitor', 1272)
  const hearthHuts = plan.huts.filter(h => h.index <= 2)
  for (let i = 0; i < hearthHuts.length; i++) {
    const a = hearthHuts[i], b = hearthHuts[(i + 1) % hearthHuts.length]
    if (i === hearthHuts.length - 1) continue
    const mx = (a.lx + b.lx) * 0.5, mz = (a.lz + b.lz) * 0.5
    if (Math.hypot(mx, mz) < 6.5) continue
    const len = Math.hypot(mx, mz) || 1
    // Face inward toward the hearth
    const nx = -mx / len, nz = -mz / len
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
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i], b = anchors[(i + 1) % anchors.length]
      if (a.distanceTo(b) < 28) pairs.push([a, b])
    }
  }
  // Also drape cozy garlands from each hut peak ONLY to a nearby post on the same side (never crossing the central hearth/driveway!).
  for (const hut of plan.huts) {
    const peakH = hut.ledge + (hut.kind === 'dome' ? 3.0 : 3.05) * hut.scale
    const peak = new V(hut.lx, c.ground(hut.lx, hut.lz) + peakH, hut.lz)
    let best: THREE.Vector3 | null = null, bestD = 12
    for (const a of anchors) {
      if (a.x * hut.lx <= 0) continue
      const d = a.distanceTo(peak)
      if (d < bestD) { bestD = d; best = a }
    }
    if (best) pairs.push([best, peak])
  }

  const pennantTints = [berry, ochre, teal, fleece]
  for (let pi = 0; pi < pairs.length; pi++) {
    const [a, b] = pairs[pi]
    const span = a.distanceTo(b)
    const sag = Math.min(1.15, span * 0.08)
    const steps = c.steps(6, 10, 12, 16)
    const ropeAt = (t: number) => {
      const p = a.clone().lerp(b, t)
      // Lift slightly toward mid-span when crossing high between posts, then natural catenary sag.
      p.y += -sag * 4 * t * (1 - t)
      return p
    }
    c.rod(path(steps, ropeAt), 0.026, cord)

    // Hang glowing carved-ice lanterns and colorful woven triangular pennants along each festoon!
    const items = Math.max(2, Math.min(5, Math.floor(span / 3.4)))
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

/** Set each lantern on the actual drift, including the rounded shoulders. */
function approachLanterns(c: Camp, glow: GlowSurface, cavern: CavernPlacement,
  heightAt: (x: number, z: number) => number, phase: number) {
  const home = cavern.yetiSanctuary!
  const point = { x: 0, z: 0 }
  for (const { sideSign, li, s, t } of approachPosts(cavern)) {
    toWorld(cavern, s, t, point)
    const { lx, lz } = cavernOffsetToHearthLocal(s - home.hearthS, t - home.hearthT)
    const base = new V(lx, heightAt(point.x, point.z) - home.hearthY - FLOOR_LIFT, lz)
    if (li === 2) {
      // From the meadow the portal can be off the edge of a narrow phone
      // view. A pair of high lamps marks the start of the climb above the flowers.
      const top = base.clone().add(new V(0, 3.25, 0))
      c.rod([base.clone().add(new V(0, -.4, 0)), top], .16, pineWarm)
      const arm = top.clone().add(new V(0, .2, 1.65))
      c.rod([top, arm], .11, bark)
      c.rod([top.clone().add(new V(0, -.75, 0)), top.clone().lerp(arm, .45)], .075, pineWarm)
      addIceLantern(c, glow, top.clone().add(new V(0, .52, 0)), .43, phase)
      const lamp = arm.clone().add(new V(0, -.76, 0))
      c.rod([arm, lamp], .035, cord)
      addIceLantern(c, glow, lamp, .36, phase + 1.7)
      continue
    }
    const top = base.clone().add(new V(0, 1.22, 0))
    c.rod([base.clone().add(new V(0, -0.5, 0)), top], 0.14, pineWarm)
    const armTip = top.clone().add(new V(-sideSign * 0.45, 0.08, 0))
    c.rod([top, armTip], 0.05, bark)
    const lanternPos = armTip.clone().add(new V(0, -0.34, 0))
    c.rod([armTip, lanternPos.clone().add(new V(0, 0.16, 0))], 0.02, cord)
    addIceLantern(c, glow, lanternPos, 0.22, phase + li * 1.7 + sideSign * 0.9)
  }
}

/** Hang ice from the measured underside, leaving the through lane clear.
 * The same anchors feed all three existing frame meshes. */
function* iceFringe(cave: CavernPlacement, seed: number) {
  const home = cave.yetiSanctuary!
  const random = randomStream(seed ^ 0x1ce)
  const anchors: { x: number; y: number; z: number; length: number }[] = []
  const sample = { value: 0, skin: 0 }
  // A continuous scalloped lip, not a row of freestanding cones.
  // Each short drip overlaps its neighbours where it meets the roof.
  for (let i = 0; i < 4; i++) {
    yield
    const crown = i < 2
    const count = 5 + Math.floor(random() * 5)
    for (let j = 0; j < count; j++) {
      const offset = (j - count / 2) * .32 + random() * .09
      const r = home.chimneyRadius + 1.9 + .09 * cos(j)
      const a = .86 + i * 2.55 + offset / r
      const s = crown ? home.hearthS + r * cos(a) : 9 + .16 * mSin(offset)
      const t = crown ? home.hearthT + r * mSin(a) : centreline(cave, s) + (i === 2 ? -3 : 3) + offset
      const floor = floorAt(cave, s) + FLOOR_LIFT
      const height = crown ? home.hallHeight + 6 : 15
      for (let h = 5; h <= height; h += .25) {
        const y = floor + h
        if (rockField(cave, s, t, y, floor + height + 8, sample).value < 0) continue
        if (h > 5.5) anchors.push({
          x: home.hearthT - t, y: y - home.hearthY - FLOOR_LIFT, z: s - home.hearthS,
          length: .2 + 1.2 * random() ** 2,
        })
        break
      }
    }
  }
  return anchors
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
  update(seconds: number, detail: 0 | 1 | 2, night?: number): void
  dispose(): void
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
  const phase = 2 * PI * randomStream(seed ^ 0x1272)()
  const glyphLines = yetiGlyph('visitor', seed ^ 0x1272)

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
  const towardFire = vec3(0, 1.4, 0).sub(positionGeometry)
  const bounce = normalGeometry.dot(towardFire.normalize()).abs().mul(.78).add(.22).clamp()
    .div(towardFire.dot(towardFire).mul(.005).add(1))
  wool.emissiveNode = vec3(.63, .29, .115).mul(bounce).mul(diffuseColor.rgb)

  // Keep the exposed posts at outdoor brightness. The huts are behind
  // several metres of rock, even when the sun is high.
  let daylight = 1
  timber.colorNode = vec3(uniform(1).onObjectUpdate(({ object }) => object?.parent === exterior ? 1 : daylight))
  const woolShade = uniform(1)
  wool.colorNode = (wool.colorNode as THREE.Node<'vec3'>).mul(woolShade)
  const fringe = yield* iceFringe(cavern, seed)
  const signs = yield* wallSigns(cavern)
  const ice = new THREE.Color(0x57718b)
  const tip = new THREE.Color(0x81a2bc)

  // The ice is in the frame batch. Its tips catch the cold of the shaft.
  const frost = attribute('color', 'vec3')
  const icicle = frost.b.sub(frost.r).max(0).mul(positionGeometry.y.sub(1).clamp())
  timber.emissiveNode = vec3(.63, .29, .115).mul(bounce).mul(diffuseColor.rgb)
    .add(vec3(.09, .155, .24).mul(icicle))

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

  // The lanterns on the bank must remain visible when the cave is hidden.
  const exterior = new THREE.Group()
  exterior.name = 'Snow approach'
  if (heightAt && cavern.yetiSanctuary.snowApproach) {
    yield
    const bank = new Camp(ground, 2, mobile, phase)
    const lights = new GlowSurface()
    approachLanterns(bank, lights, cavern, heightAt, phase)
    const posts = new THREE.Mesh(bank.frame.geometry(), timber)
    const lanterns = new THREE.Mesh(lights.geometry(), lanternMat)
    posts.name = 'Lantern posts'
    lanterns.name = 'Lanterns'
    posts.receiveShadow = !mobile
    exterior.add(posts, lanterns)
  }

  // Build every distance before the covered draw, including hidden huts.
  const levels: THREE.Mesh[][] = []
  for (const detail of [0, 1, 2] as const) {
    yield
    const c = new Camp(ground, detail, mobile, phase)
    const glow = new GlowSurface()
    for (const hut of plan.huts) {
      if (hut.ledge) {
        const y = ground(hut.lx, hut.lz)
        c.frame.panel(12, 3, (u, v) => {
          const a = 2 * PI * u
          const r = hut.radius * (1.07 + .045 * cos(5 * a)) * (v === 1 ? 0 : 1 - .12 * v)
          const x = hut.lx + r * cos(a), z = hut.lz + r * mSin(a)
          return new V(x, v === 0 ? ground(x, z) - .15 : y + hut.ledge * Math.min(1, 1.5 * v), z)
        }, (_u, v) => v < .5 ? ash : stoneFrost)
      }
      if (hut.kind === 'aframe' && detail > 0) {
        const pt = hutLocal(hut, ground)
        for (const x of [-1.85, -.65]) c.rod([pt(x, 0, 1.87), pt(x, 1.66, 1.87)], .046, bark)
        c.rod([pt(-1.95, 1.56, 1.87), pt(-.55, 1.56, 1.87)], .055, pineWarm)
        for (let i = 0; i < 3; i++) {
          c.wool.panel(3, 4, (u, v) => pt(-1.78 + i * .36 + u * .31,
            1.61 - v * (.8 + .14 * (i % 2)), 1.93 + .09 * mSin(PI * v) + .04 * cos(2 * PI * u)))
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
    yield
    buildOverheadGarlands(c, glow, plan, phase)
    yield
    for (const line of signs) c.rod(line, .04, tip)
    for (const p of fringe) {
      c.frame.panel(c.steps(4, 5, 6, 7), 4, (u, v) => {
        const a = u * 2 * PI
        const r = (.32 + .045 * p.length) * (1 - v ** 1.6) ** 1.7 + .008
        return new V(p.x + r * cos(a) + .04 * v, p.y + .62 * (1 - v) - v * p.length, p.z + r * mSin(a))
      }, (_, v) => ice.clone().lerp(tip, v), true)
    }
    yield
    const meshes: THREE.Mesh[] = [new THREE.Mesh(c.frame.geometry(), timber)]
    yield
    meshes.push(new THREE.Mesh(c.wool.geometry(), wool))
    yield
    meshes.push(new THREE.Mesh(glow.geometry(), lanternMat))
    const labels = ['timber', 'wool', 'lanterns'] as const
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
    update(seconds: number, detail: 0 | 1 | 2, night = 1) {
      daylight = woolShade.value = .33 + .67 * night
      glowClock.value = seconds % 4096
      if (shown === detail) return
      for (const m of levels[shown]) m.visible = false
      for (const m of levels[detail]) m.visible = true
      shown = detail
    },
    dispose() {
      exterior.removeFromParent()
      for (const mesh of exterior.children) if (mesh instanceof THREE.Mesh) mesh.geometry.dispose()
      exterior.clear()
      root.removeFromParent()
      for (const meshes of levels) for (const m of meshes) m.geometry.dispose()
      root.clear()
      timber.dispose()
      wool.dispose()
      lanternMat.dispose()
    },
  }
}
