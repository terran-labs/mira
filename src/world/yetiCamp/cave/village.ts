/** Three meshes per detail level. Each household shares the same materials
 * and adds no lights or texture samplers. */
import * as THREE from 'three/webgpu'
import { attribute, float, sin, uniform, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { wovenWool } from '../../creatures/glacialFauna/yetiWool'
import { randomStream, scenery, type Ground } from '../../creatures/worldFauna/sculpt'
import {
  CLEAR_LANE_HALF, FLOOR_LIFT, type CavernPlacement,
  centreline, clearLaneDistance, floorAt, toWorld,
} from '../../terrain/caves/cavernShape'
import { yetiGlyph } from '../language'
import { ash, bark, Camp, cord, cos, fleece, path, PI, sin as mSin, V } from '../objects/surface'

export interface InteriorHutPlan {
  /** Household number, stable across detail levels. */
  index: number
  kind: 'dome' | 'aframe'
  /** Position in cavern-local (s, t) metres. */
  s: number
  t: number
  /** Position relative to interior hearth in hearth-local (x, z) metres (+Z = +dir into cave, +X = -t right). */
  lx: number
  lz: number
  /** World-space canonical position on cavern floor. */
  worldX: number
  worldY: number
  worldZ: number
  /** Footprint collision radius (m). */
  radius: number
  /** Yaw in hearth-local frame so doorway faces inward toward the central hearth. */
  yaw: number
  scale: number
  ledge: number
}

export interface InteriorPostPlan {
  s: number
  t: number
  lx: number
  lz: number
  worldX: number
  worldY: number
  worldZ: number
  height: number
  radius: number
  role: 'entrance' | 'plaza'
}

export interface InteriorVillagePlan {
  /** Cavern floor elevation at the interior hearth (m). */
  hearthX: number
  hearthY: number
  hearthZ: number
  /** Basis rotation matching cavern frame: local +Z = +dir, local +X = (dirZ, -dirX) = -t. */
  dirX: number
  dirZ: number
  huts: InteriorHutPlan[]
  posts: InteriorPostPlan[]
}

/** Convert cavern-local (ds, dt) offset from interior hearth to hearth-local (lx, lz) where +Z = +dir, +X = -t. */
export function cavernOffsetToHearthLocal(ds: number, dt: number): { lx: number; lz: number } {
  // toWorld(c, s, t) = c + s*(dirX, dirZ) + t*(-dirZ, dirX)
  // Hearth group rotation.y = atan2(dirX, dirZ) maps local (lx, 0, lz) to:
  //   wx = hx + lx * dirZ + lz * dirX
  //   wz = hz - lx * dirX + lz * dirZ
  // Comparing with ds*(dirX, dirZ) + dt*(-dirZ, dirX): lz = ds, lx = -dt!
  return { lx: -dt, lz: ds }
}

/**
 * Deterministically plan the perimeter huts and carved lantern/totem posts inside the grand
 * Yeti home cavern hall, guaranteeing every hut sits strictly inside the carved hall floor and
 * cleanly outside both the Cyber Leviathan clear lane and the central hearth plaza.
 */
export function planInteriorVillage(cavern: CavernPlacement): InteriorVillagePlan | null {
  const s = cavern.yetiSanctuary
  if (!s) return null

  const { hallS, hallT, hallLong, hallWide, hearthS, hearthT, hearthX, hearthY, hearthZ, side } = s
  const w = { x: 0, z: 0 }
  const huts: InteriorHutPlan[] = []

  // Elliptical interior check with 1.8 m wall-relief breathing room so huts never clip rock walls.
  const fitsHall = (ps: number, pt: number, rad: number) => {
    const rL = Math.max(6, hallLong - rad - 1.8)
    const rW = Math.max(6, hallWide - rad - 1.8)
    const es = (ps - hallS) / rL
    const et = (pt - hallT) / rW
    return es * es + et * et <= 0.94
  }

  const fitsClearances = (ps: number, pt: number, rad: number, minHearthDist: number) => {
    // Keep strictly clear of the Cyber Leviathan driving lane along the cavern centreline.
    const laneDist = Math.abs(pt - centreline(cavern, Math.max(0, Math.min(cavern.length, ps))))
    if (laneDist < CLEAR_LANE_HALF + rad + 2.1) return false
    if (clearLaneDistance(cavern, ps, pt) < CLEAR_LANE_HALF + rad + 0.8 && Math.hypot(ps - hallS, pt - hallT) < 6) return false
    // Keep a spacious open plaza around the interior campfire hearth.
    if (Math.hypot(ps - hearthS, pt - hearthT) < minHearthDist + rad) return false
    // Keep huts separated from each other so Yetis and players can walk between them.
    for (const other of huts) {
      if (Math.hypot(ps - other.s, pt - other.t) < other.radius + rad + 2.2) return false
    }
    return fitsHall(ps, pt, rad)
  }

  // Smaller homes occupy gaps along the curved ends.
  const hutTemplates: readonly {
    kind: 'dome' | 'aframe'
    /** Normalized offsets relative to hall radii, or directional anchor from hearth. */
    ang: number
    radialFrac: number
    scale: number
    radius: number
    flank: 'hearth' | 'opposite'
  }[] = [
    // 0: Elder's Grand Round Wool-Dome Hut right behind the hearth
    { kind: 'dome', ang: 0, radialFrac: 0.78, scale: 1.08, radius: 2.65, flank: 'hearth' },
    // 1: Front-Flank Cozy Dome Hut greeting drivers entering the cavern
    { kind: 'dome', ang: -0.78, radialFrac: 0.76, scale: 0.96, radius: 2.38, flank: 'hearth' },
    // 2: Back-Flank Cozy Dome Hut toward the deeper cavern arch
    { kind: 'dome', ang: 0.78, radialFrac: 0.76, scale: 0.94, radius: 2.35, flank: 'hearth' },
    // 3: Weaver's Timber A-Frame Craft Hut across the drive lane (front)
    { kind: 'aframe', ang: -0.52, radialFrac: 0.72, scale: 1.0, radius: 2.35, flank: 'opposite' },
    // 4: Carver's Stone-Base Timber Hut across the drive lane (rear)
    { kind: 'aframe', ang: 0.56, radialFrac: 0.72, scale: 0.95, radius: 2.25, flank: 'opposite' },
    ...[-1, 1].flatMap(sign => [
      { kind: 'aframe' as const, ang: sign * 1.17, radialFrac: .93, scale: .67, radius: 1.63, flank: 'hearth' as const },
      { kind: 'dome' as const, ang: sign * .97, radialFrac: .95, scale: .68, radius: 1.7, flank: 'opposite' as const },
    ]),
    { kind: 'dome', ang: 0, radialFrac: .92, scale: .71, radius: 1.78, flank: 'opposite' },
  ]

  for (let i = 0; i < hutTemplates.length; i++) {
    if (huts.length >= 9) break
    const tpl = hutTemplates[i]
    const fSide = tpl.flank === 'hearth' ? side : (-side as 1 | -1)
    let placed: { ps: number; pt: number } | null = null
    // Try preferred radial fraction first, then gently adjust radially/angularly to fit any hall size.
    for (const rScale of [1.0, 0.92, 0.84, 0.76, 1.06]) {
      for (const dAng of [0, 0.14, -0.14, 0.28, -0.28]) {
        const a = tpl.ang + dAng
        const spanS = (hallLong - tpl.radius - 2.0) * tpl.radialFrac * rScale
        const spanT = (hallWide - tpl.radius - 2.0) * tpl.radialFrac * rScale
        const ps = hallS + Math.sin(a) * spanS
        const pt = hallT + fSide * Math.cos(a) * spanT
        if (!fitsClearances(ps, pt, tpl.radius, 5.4)) continue
        placed = { ps, pt }
        break
      }
      if (placed) break
    }
    if (!placed) continue
    toWorld(cavern, placed.ps, placed.pt, w)
    const wy = floorAt(cavern, placed.ps) + FLOOR_LIFT
    const { lx, lz } = cavernOffsetToHearthLocal(placed.ps - hearthS, placed.pt - hearthT)
    // Doorway faces inward toward the central hearth (local +Z of hut points out the doorway).
    const yaw = Math.atan2(-lx, -lz)
    huts.push({
      index: i,
      kind: tpl.kind,
      s: placed.ps,
      t: placed.pt,
      lx,
      lz,
      worldX: w.x,
      worldY: wy,
      worldZ: w.z,
      radius: tpl.radius,
      yaw,
      scale: tpl.scale,
      ledge: i < 5 ? 0 : .38 + (i % 2) * .18,
    })
  }

  // Carved totem lantern posts: 2 flanking the grand cave entrance throat + 4 framing the village plaza.
  const posts: InteriorPostPlan[] = []
  const tryPost = (ps: number, pt: number, height: number, role: 'entrance' | 'plaza') => {
    const laneDist = Math.abs(pt - centreline(cavern, Math.max(0, Math.min(cavern.length, ps))))
    if (laneDist < CLEAR_LANE_HALF + 2.4) return
    if (Math.hypot(ps - hearthS, pt - hearthT) < 5.2) return
    for (const h of huts) if (Math.hypot(ps - h.s, pt - h.t) < h.radius + 1.4) return
    toWorld(cavern, ps, pt, w)
    const wy = floorAt(cavern, ps) + FLOOR_LIFT
    const { lx, lz } = cavernOffsetToHearthLocal(ps - hearthS, pt - hearthT)
    posts.push({ s: ps, t: pt, lx, lz, worldX: w.x, worldY: wy, worldZ: w.z, height, radius: 0.34, role })
  }

  // Two entrance lantern totems standing inside the grand cave mouth welcoming arriving drivers.
  const entS = Math.min(hallS - hallLong * 0.65, Math.max(cavern.portal + 4, 12))
  const entT = centreline(cavern, Math.max(0, entS))
  const entOff = Math.max(CLEAR_LANE_HALF + 3.4, cavern.tunnelHalf - 2.4)
  tryPost(entS, entT + entOff, 5.1, 'entrance')
  tryPost(entS, entT - entOff, 5.1, 'entrance')

  // Four village plaza garland/lantern posts framing the 4 quadrants around the central plaza.
  // Try preferred positions first, nudging smoothly inward if a hut stands nearby.
  const plazaQuadrants: readonly [number, number][] = [
    [-1, 1],
    [1, 1],
    [-1, -1],
    [1, -1],
  ]
  for (const [sSign, tSign] of plazaQuadrants) {
    const before = posts.length
    for (const frac of [0.46, 0.36, 0.54, 0.28]) {
      const ps = hallS + sSign * Math.max(5.8, hallLong * frac)
      const pt = tSign > 0
        ? hearthT + side * (3.6 + 3.0 * frac)
        : centreline(cavern, Math.max(0, Math.min(cavern.length, ps))) - side * Math.max(5.0, hallWide * (0.28 + 0.16 * frac))
      if (!fitsHall(ps, pt, 1.0)) continue
      tryPost(ps, pt, 6.2, 'plaza')
      if (posts.length > before) break
    }
  }

  return {
    hearthX,
    hearthY,
    hearthZ,
    dirX: cavern.dirX,
    dirZ: cavern.dirZ,
    huts,
    posts,
  }
}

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

export interface ApproachRampPlan {
  /** World-space bottom foot of the ramp on the snow valley floor. */
  startX: number
  startY: number
  startZ: number
  /** World-space top sill of the ramp flush with the cave mouth floor. */
  endX: number
  endY: number
  endZ: number
  /** Hearth-local endpoints (+Z = +dir, +X = -t, y relative to hearthBaseY). */
  lx0: number
  ly0: number
  lz0: number
  lx1: number
  ly1: number
  lz1: number
  /** Horizontal unit vector from start -> end in world space. */
  ux: number
  uz: number
  horizLen: number
  rise: number
  slopeLen: number
  pitch: number
  yaw: number
  halfWidth: number
}

/**
 * Plan a handcrafted Yeti lashed-timber & snow-packed entry causeway ramp when the cave mouth
 * sits on a snowy mountainside more than 2.5 m above the valley floor outside. Anchored on the
 * open flank opposite the outdoor welcome terrace so any vehicle glides smoothly (~18 deg) right
 * up into the grand cavern hall without altering the terrain heightfield or outdoor Yeti camp.
 */
export function planApproachRamp(
  cavern: CavernPlacement,
  heightAt?: (x: number, z: number) => number,
): ApproachRampPlan | null {
  const s = cavern.yetiSanctuary
  if (!s || !heightAt) return null

  const tTerrace = -(s.terraceX - cavern.x) * cavern.dirZ + (s.terraceZ - cavern.z) * cavern.dirX
  const openSide = tTerrace <= 0 ? 1 : -1
  const startS = -33.0
  const startT = openSide * 4.5
  const endS = 0.0
  const endT = 0
  const w0 = { x: 0, z: 0 }, w1 = { x: 0, z: 0 }
  toWorld(cavern, startS, startT, w0)
  toWorld(cavern, endS, endT, w1)

  const startY = heightAt(w0.x, w0.z)
  const endY = floorAt(cavern, endS) + FLOOR_LIFT
  const rise = endY - startY
  if (!Number.isFinite(rise) || rise <= 2.5) return null

  const dx = w1.x - w0.x, dz = w1.z - w0.z
  const horizLen = Math.hypot(dx, dz)
  if (horizLen < 12) return null
  const ux = dx / horizLen, uz = dz / horizLen
  const slopeLen = Math.hypot(horizLen, rise)
  const pitch = Math.atan2(rise, horizLen)
  const yaw = Math.atan2(ux, uz)

  const hearthBaseY = s.hearthY + FLOOR_LIFT
  const loc0 = cavernOffsetToHearthLocal(startS - s.hearthS, startT - s.hearthT)
  const loc1 = cavernOffsetToHearthLocal(endS - s.hearthS, endT - s.hearthT)

  return {
    startX: w0.x, startY, startZ: w0.z,
    endX: w1.x, endY, endZ: w1.z,
    lx0: loc0.lx, ly0: startY - hearthBaseY, lz0: loc0.lz,
    lx1: loc1.lx, ly1: endY - hearthBaseY, lz1: loc1.lz,
    ux, uz, horizLen, rise, slopeLen, pitch, yaw,
    halfWidth: 3.6,
  }
}

/**
 * Handcrafted Yeti timber-cribbed entry causeway ramp leading from the snow valley straight up
 * into the grand glowing cave mouth (merged into existing timber & lantern meshes -> 0 extra draws).
 */
function buildApproachRamp(
  c: Camp,
  glow: GlowSurface,
  ramp: ApproachRampPlan,
  cavern: CavernPlacement,
  heightAt: (x: number, z: number) => number,
  phase: number,
) {
  const s = cavern.yetiSanctuary!
  const hearthBaseY = s.hearthY + FLOOR_LIFT
  const dx = ramp.lx1 - ramp.lx0, dy = ramp.ly1 - ramp.ly0, dz = ramp.lz1 - ramp.lz0
  const horiz = Math.hypot(dx, dz) || 1
  // Local right vector perpendicular to ramp axis in XZ plane.
  const rx = dz / horiz, rz = -dx / horiz
  const hw = ramp.halfWidth

  // Point helper: u in [-0.05..1.03] along ramp, w in [-1..1] across width, offY vertical offset.
  const at = (u: number, w: number, offY = 0) => new V(
    ramp.lx0 + dx * u + rx * (w * hw),
    ramp.ly0 + dy * u + offY,
    ramp.lz0 + dz * u + rz * (w * hw),
  )

  const worldGroundLocalY = (u: number, w: number) => {
    const wx = ramp.startX + (ramp.endX - ramp.startX) * u + (ramp.uz * w * hw)
    const wz = ramp.startZ + (ramp.endZ - ramp.startZ) * u - (ramp.ux * w * hw)
    return heightAt(wx, wz) - hearthBaseY
  }

  // 1. Wide timber-log corduroy deck with frosted snow dusting in the center tire tracks.
  const deckCols = c.steps(4, 6, 8, 10)
  const deckRows = c.steps(12, 16, 22, 28)
  c.frame.panel(deckCols, deckRows, (u, v) => {
    const along = -0.05 + v * 1.04
    const across = (u - 0.5) * 2
    const plankRib = 0.025 * mSin(v * PI * 44)
    // Feather the top crest seamlessly into the cave mouth floor so zero timber lip pokes above the sill.
    const crestFade = along > 0.88 ? -0.10 * ((along - 0.88) / 0.12) : 0
    return at(along, across, plankRib + crestFade)
  }, (u, v) => {
    const across = Math.abs((u - 0.5) * 2)
    const plank = Math.floor(v * 26) % 2
    const seam = Math.pow(Math.abs(mSin(v * PI * 26)), 0.4)
    const wood = (plank ? bark : pineWarm).clone().multiplyScalar(0.76 + 0.24 * seam)
    // Light frosted snow dusting along edges and center crown so ramp blends naturally into Glacial snow.
    const frost = across > 0.72 ? 0.36 : across < 0.22 ? 0.18 : 0.08
    return wood.lerp(iceCage, frost)
  })

  // Rustic cross-timber corduroy ribs (detail > 0) so the causeway reads unmistakably as Yeti log craft.
  if (c.detail > 0) {
    const logCount = c.detail >= 2 ? 13 : 8
    for (let k = 0; k < logCount; k++) {
      const lu = 0.03 + (k / (logCount - 1)) * 0.84
      c.rod([at(lu, -0.96, 0.02), at(lu, 0.96, 0.02)], 0.085, k % 2 === 0 ? bark : pineWarm)
    }
  }

  // 2. Solid timber-and-stone cribbing side skirts dropping smoothly into the snowy mountain slope.
  for (const sideSign of [-1, 1]) {
    c.frame.panel(c.steps(6, 10, 12, 16), 2, (u, v) => {
      const along = -0.03 + u * 0.98
      const deckY = ramp.ly0 + dy * along
      const gY = Math.min(deckY - 0.35, worldGroundLocalY(along, sideSign) - 0.9)
      const y = gY + (deckY + 0.02 - gY) * v
      const flare = (1 - v) * 0.45 * sideSign
      return new V(
        ramp.lx0 + dx * along + rx * (sideSign * hw + flare),
        y,
        ramp.lz0 + dz * along + rz * (sideSign * hw + flare),
      )
    }, (u, v) => {
      const timberRow = Math.floor(v * 5 + u * 3) % 2
      return (timberRow ? bark : stoneDark).clone().lerp(iceCage, 0.12 * (1 - v)).multiplyScalar(0.74 + 0.22 * v)
    })

    // Notched low timber wheel-guard curb rail along each deck edge (tapers cleanly before cave sill).
    c.rod(path(c.steps(8, 10, 12, 14), t => {
      const along = -0.02 + t * 0.93
      const endDrop = t > 0.9 ? -0.14 * ((t - 0.9) / 0.1) : 0
      return at(along, sideSign * 0.96, 0.15 + endDrop)
    }), 0.13, pineWarm)

    // Sturdy vertical cribbing timber posts anchored down into the hillside every ~6 m.
    const postUs = c.detail > 0 ? [0.08, 0.28, 0.5, 0.72, 0.92] : [0.12, 0.5, 0.88]
    for (const pu of postUs) {
      const top = at(pu, sideSign * 1.01, 0.36)
      const gY = Math.min(top.y - 0.8, worldGroundLocalY(pu, sideSign * 1.02) - 0.9)
      c.rod([new V(top.x, gY, top.z), top], 0.16, bark)
    }

    // Two pairs of warm carved-ice lantern bollards lighting the causeway entrance and mid-climb!
    for (let li = 0; li < 2; li++) {
      const lu = li === 0 ? 0.08 : 0.52
      const base = at(lu, sideSign * 1.03, 0.0)
      const top = base.clone().add(new V(0, 2.05, 0))
      c.rod([base.clone().add(new V(0, -0.5, 0)), top], 0.14, pineWarm)
      const armTip = top.clone().add(new V(-rx * sideSign * 0.45, 0.08, -rz * sideSign * 0.45))
      c.rod([top, armTip], 0.05, bark)
      const lanternPos = armTip.clone().add(new V(0, -0.34, 0))
      c.rod([armTip, lanternPos.clone().add(new V(0, 0.16, 0))], 0.02, cord)
      addIceLantern(c, glow, lanternPos, 0.22, phase + li * 1.7 + sideSign * 0.9)
    }
  }
}

export interface InteriorVillageObjects {
  root: THREE.Group
  plan: InteriorVillagePlan
  stats: { drawCalls: number; triangles: number }
  update(seconds: number, detail: 0 | 1 | 2): void
  dispose(): void
}

export function createInteriorVillageObjects(
  cavern: CavernPlacement,
  seed: number,
  mobile: boolean,
  ground: Ground,
  heightAt?: (x: number, z: number) => number,
): InteriorVillageObjects | null {
  const plan = planInteriorVillage(cavern)
  if (!plan || !cavern.yetiSanctuary) return null
  const ramp = planApproachRamp(cavern, heightAt)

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

  const levels = ([0, 1, 2] as const).map(detail => {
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
    }
    for (let i = 0; i < plan.posts.length; i++) {
      buildTotemPost(c, glow, plan.posts[i], phase + i * 0.93)
    }
    buildHearthPlaza(c, plan, phase, cavern.yetiSanctuary!.side)
    buildOverheadGarlands(c, glow, plan, phase)
    if (ramp && heightAt) buildApproachRamp(c, glow, ramp, cavern, heightAt, phase)

    const meshes = [
      new THREE.Mesh(c.frame.geometry(), timber),
      new THREE.Mesh(c.wool.geometry(), wool),
      new THREE.Mesh(glow.geometry(), lanternMat),
    ]
    const labels = ['timber', 'wool', 'lanterns'] as const
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i]
      m.name = `Yeti cave village ${labels[i]} ${detail}`
      m.visible = detail === 0
      m.castShadow = false
      m.receiveShadow = !mobile && i < 2
      root.add(m)
    }
    return meshes
  })

  const nearTris = levels[2].reduce((sum, m) => sum + (m.geometry.index?.count ?? 0) / 3, 0)
  let shown: 0 | 1 | 2 = 0

  return {
    root,
    plan,
    stats: { drawCalls: 3, triangles: Math.round(nearTris) },
    update(seconds: number, detail: 0 | 1 | 2) {
      glowClock.value = seconds % 4096
      if (shown === detail) return
      for (const m of levels[shown]) m.visible = false
      for (const m of levels[detail]) m.visible = true
      shown = detail
    },
    dispose() {
      root.removeFromParent()
      for (const meshes of levels) for (const m of meshes) m.geometry.dispose()
      root.clear()
      timber.dispose()
      wool.dispose()
      lanternMat.dispose()
    },
  }
}
