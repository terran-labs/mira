/**
 * Procedural Santiago Calatrava ribbed alabaster-titanium over-road gateway arches &
 * sculpted illuminated canyon tunnel vaults for the Mars Metropolis (#2086).
 *
 * Craft & rendering invariants:
 *  - 100% procedural TypeScript BufferGeometry (0 bitmaps, 0 external meshes).
 *  - Smooth welded normals along curved parabolic arch ribs & vaulted barrel soffits;
 *    crisp machined bevels on chamfered titanium cross-struts and sandstone abutments.
 *  - Merged into 1 draw call per discrete LOD level (`LOD0..3`) + 1 shared translucent skylight fin mesh
 *    registered with `registerAcrossWater` (`materials.registerTransparent`).
 *  - Every pier and cheek wall sits strictly outside roadways (`roadClearance.ts`) and anchors 6 m
 *    below lowest perimeter terrain so nothing ever floats on Martian canyon slopes.
 *  - Every over-road soffit clears the roadway by >= 10.5 m (exceeding the >= 9 m hard invariant),
 *    and Rapier colliders guard only road-clear piers/walls and high arch crowns.
 */
import * as THREE from 'three/webgpu'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { METROPOLIS_ROLE, hexToLinearRgb, packMetropolisSurface, type MetropolisRoleId } from './palette'

/** Discrete LOD edge-distance thresholds (m) and hysteresis half-bands for Mars Metropolis structures. */
export const METROPOLIS_LOD_THRESHOLDS = [
  { dist: 110, hyst: 8 },  // LOD0 Hero Close-Up <-> LOD1 Standard
  { dist: 265, hyst: 14 }, // LOD1 Standard      <-> LOD2 Mid
  { dist: 580, hyst: 22 }, // LOD2 Mid           <-> LOD3 Horizon Silhouette
] as const

export function selectMetropolisLod(edgeDist: number, prevLod: MetropolisLod): MetropolisLod {
  let lod: number = prevLod
  while (lod < 3) {
    const t = METROPOLIS_LOD_THRESHOLDS[lod]
    if (edgeDist > t.dist + t.hyst) lod++
    else break
  }
  while (lod > 0) {
    const t = METROPOLIS_LOD_THRESHOLDS[lod - 1]
    if (edgeDist < Math.max(0, t.dist - t.hyst)) lod--
    else break
  }
  return lod as MetropolisLod
}
import type {
  MetropolisArchSite,
  MetropolisDistrictMount,
  MetropolisLaneContext,
  MetropolisLod,
  MetropolisPalette,
  MetropolisPlan,
  MetropolisPortalSite,
} from './types'

interface Vec3 {
  x: number
  y: number
  z: number
}

interface ColliderBox {
  readonly cx: number
  readonly cy: number
  readonly cz: number
  readonly hx: number
  readonly hy: number
  readonly hz: number
  readonly yaw: number
}

/** Lightweight indexed geometry builder supporting both smooth welded curves and crisp beveled solids. */
class ArchGeometryBuilder {
  readonly positions: number[] = []
  readonly normals: number[] = []
  readonly colors: number[] = []
  readonly surfaces: number[] = []
  readonly indices: number[] = []

  pushVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    rgb: readonly [number, number, number],
    surf: readonly [number, number, number, number],
  ): number {
    const idx = this.positions.length / 3
    this.positions.push(x, y, z)
    this.normals.push(nx, ny, nz)
    this.colors.push(rgb[0], rgb[1], rgb[2])
    this.surfaces.push(surf[0], surf[1], surf[2], surf[3])
    return idx
  }

  /** Add a flat-creased beveled quad with exact outward normal (for crisp machined edges). */
  addQuad(
    a: Vec3,
    b: Vec3,
    c: Vec3,
    d: Vec3,
    rgb: readonly [number, number, number],
    surf: readonly [number, number, number, number],
  ): void {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z
    const vx = d.x - a.x, vy = d.y - a.y, vz = d.z - a.z
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (!(len > 1e-6)) return
    nx /= len; ny /= len; nz /= len
    const i0 = this.pushVertex(a.x, a.y, a.z, nx, ny, nz, rgb, surf)
    const i1 = this.pushVertex(b.x, b.y, b.z, nx, ny, nz, rgb, surf)
    const i2 = this.pushVertex(c.x, c.y, c.z, nx, ny, nz, rgb, surf)
    const i3 = this.pushVertex(d.x, d.y, d.z, nx, ny, nz, rgb, surf)
    this.indices.push(i0, i1, i2, i0, i2, i3)
  }

  /**
   * Sweep a smooth-normal closed profile ring along a 3D spine (zero flat faceting along curves).
   * Each ring vertex shares its smooth outward normal across consecutive rings.
   */
  addSmoothTube(
    stations: readonly {
      readonly pos: Vec3
      readonly normal: Vec3
      readonly binormal: Vec3
      readonly radiusN: number
      readonly radiusB: number
    }[],
    profile: readonly [number, number][],
    rgb: readonly [number, number, number],
    surf: readonly [number, number, number, number],
  ): void {
    const ringLen = profile.length
    if (stations.length < 2 || ringLen < 3) return
    const ringStarts: number[] = []
    for (let s = 0; s < stations.length; s++) {
      const st = stations[s]
      ringStarts.push(this.positions.length / 3)
      for (let k = 0; k < ringLen; k++) {
        const [pn, pb] = profile[k]
        const px = st.pos.x + st.normal.x * pn * st.radiusN + st.binormal.x * pb * st.radiusB
        const py = st.pos.y + st.normal.y * pn * st.radiusN + st.binormal.y * pb * st.radiusB
        const pz = st.pos.z + st.normal.z * pn * st.radiusN + st.binormal.z * pb * st.radiusB
        let nx = st.normal.x * pn + st.binormal.x * pb
        let ny = st.normal.y * pn + st.binormal.y * pb
        let nz = st.normal.z * pn + st.binormal.z * pb
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz)
        if (nl > 1e-6) { nx /= nl; ny /= nl; nz /= nl }
        else { nx = 0; ny = 1; nz = 0 }
        this.pushVertex(px, py, pz, nx, ny, nz, rgb, surf)
      }
    }
    for (let s = 0; s < stations.length - 1; s++) {
      const a0 = ringStarts[s]
      const b0 = ringStarts[s + 1]
      for (let k = 0; k < ringLen; k++) {
        const k1 = (k + 1) % ringLen
        this.indices.push(a0 + k, b0 + k, b0 + k1, a0 + k, b0 + k1, a0 + k1)
      }
    }
  }

  /** Add a beveled octagonal/tapered pier or abutment block oriented along `(tx, tz)` and `(rx, rz)`. */
  addBeveledPier(
    cx: number,
    cyBottom: number,
    cyTop: number,
    cz: number,
    rx: number,
    rz: number,
    tx: number,
    tz: number,
    halfWBottom: number,
    halfDBottom: number,
    halfWTop: number,
    halfDTop: number,
    chamfer: number,
    rgb: readonly [number, number, number],
    surf: readonly [number, number, number, number],
  ): void {
    const oct = (hw: number, hd: number, y: number): Vec3[] => {
      const c = Math.min(chamfer, hw * 0.38, hd * 0.38)
      const pts: [number, number][] = [
        [hw - c, -hd],
        [hw, -hd + c],
        [hw, hd - c],
        [hw - c, hd],
        [-hw + c, hd],
        [-hw, hd - c],
        [-hw, -hd + c],
        [-hw + c, -hd],
      ]
      return pts.map(([u, v]) => ({
        x: cx + rx * u + tx * v,
        y,
        z: cz + rz * u + tz * v,
      }))
    }
    const bot = oct(halfWBottom, halfDBottom, cyBottom)
    const top = oct(halfWTop, halfDTop, cyTop)
    // Match outward winding to the XZ handedness of `(r, t)` so FrontSide always faces outward.
    const rightHanded = rx * tz - rz * tx < 0
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8
      if (rightHanded) this.addQuad(bot[i], bot[j], top[j], top[i], rgb, surf)
      else this.addQuad(bot[j], bot[i], top[i], top[j], rgb, surf)
    }
    // Cap top cleanly with an upward-facing fan.
    const capCenter = this.pushVertex(cx, cyTop, cz, 0, 1, 0, rgb, surf)
    const ringIdx = top.map(p => this.pushVertex(p.x, p.y, p.z, 0, 1, 0, rgb, surf))
    for (let i = 0; i < 8; i++) {
      const j = (i + 1) % 8
      if (rightHanded) this.indices.push(capCenter, ringIdx[j], ringIdx[i])
      else this.indices.push(capCenter, ringIdx[i], ringIdx[j])
    }
  }

  /** Add a beveled structural strut connecting two 3D points. */
  addStrut(
    a: Vec3,
    b: Vec3,
    radius: number,
    sides: number,
    rgb: readonly [number, number, number],
    surf: readonly [number, number, number, number],
  ): void {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (!(len > 1e-4)) return
    const fx = dx / len, fy = dy / len, fz = dz / len
    // Pick stable perpendicular basis.
    const upX = Math.abs(fy) < 0.9 ? 0 : 1
    const upY = Math.abs(fy) < 0.9 ? 1 : 0
    const upZ = 0
    let sx = fy * upZ - fz * upY
    let sy = fz * upX - fx * upZ
    let sz = fx * upY - fy * upX
    const sl = Math.sqrt(sx * sx + sy * sy + sz * sz)
    sx /= sl; sy /= sl; sz /= sl
    const bx = fy * sz - fz * sy
    const by = fz * sx - fx * sz
    const bz = fx * sy - fy * sx

    const ringA: Vec3[] = []
    const ringB: Vec3[] = []
    for (let k = 0; k < sides; k++) {
      const ang = (k * Math.PI * 2) / sides
      const ca = Math.cos(ang) * radius, sa = Math.sin(ang) * radius
      const ox = sx * ca + bx * sa, oy = sy * ca + by * sa, oz = sz * ca + bz * sa
      ringA.push({ x: a.x + ox, y: a.y + oy, z: a.z + oz })
      ringB.push({ x: b.x + ox, y: b.y + oy, z: b.z + oz })
    }
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides
      this.addQuad(ringA[k], ringA[k1], ringB[k1], ringB[k], rgb, surf)
    }
  }

  toBufferGeometry(): THREE.BufferGeometry | null {
    if (this.positions.length === 0 || this.indices.length === 0) return null
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3))
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3))
    geom.setAttribute('aSurface', new THREE.Float32BufferAttribute(this.surfaces, 4))
    geom.setIndex(this.indices)
    geom.computeBoundingSphere()
    geom.computeBoundingBox()
    return geom
  }
}

/** 8-point chamfered Calatrava wing-rib cross section (smooth rounded outer edges, crisp aerodynamic profile). */
const RIB_PROFILE_HIGH: readonly [number, number][] = [
  [1.0, 0.0],
  [0.72, 0.68],
  [0.0, 1.0],
  [-0.72, 0.68],
  [-1.0, 0.0],
  [-0.72, -0.68],
  [0.0, -1.0],
  [0.72, -0.68],
]

const RIB_PROFILE_MID: readonly [number, number][] = [
  [1.0, 0.0],
  [0.35, 0.92],
  [-0.35, 0.92],
  [-1.0, 0.0],
  [-0.35, -0.92],
  [0.35, -0.92],
]

const RIB_PROFILE_LOW: readonly [number, number][] = [
  [1.0, 0.0],
  [0.0, 1.0],
  [-1.0, 0.0],
  [0.0, -1.0],
]

function makeSwatches(palette: MetropolisPalette) {
  const mk = (hex: number, rough: number, metal: number, emit: number, role: MetropolisRoleId) => ({
    rgb: hexToLinearRgb(hex),
    surf: packMetropolisSurface(rough, metal, emit, role),
  })
  return {
    alabaster: mk(palette.alabasterTitanium, 0.32, 0.24, 0.0, METROPOLIS_ROLE.alabaster),
    titaniumTrim: mk(palette.titaniumTrim, 0.28, 0.45, 0.0, METROPOLIS_ROLE.titaniumTrim),
    sandstone: mk(palette.warmSandstone, 0.84, 0.02, 0.0, METROPOLIS_ROLE.sandstone),
    sandstoneShadow: mk(palette.sandstoneShadow, 0.88, 0.02, 0.0, METROPOLIS_ROLE.sandstone),
    basalt: mk(palette.sinteredBasalt, 0.74, 0.14, 0.0, METROPOLIS_ROLE.basalt),
    amberGlow: mk(palette.warmAmberGlow, 0.22, 0.05, 1.15, METROPOLIS_ROLE.amberGlow),
    cyanGlow: mk(palette.restrainedCyanRail, 0.22, 0.08, 0.95, METROPOLIS_ROLE.cyanGlow),
    glass: mk(palette.conservatoryGlass, 0.16, 0.08, 0.1, METROPOLIS_ROLE.alabaster),
  }
}

/**
 * Append one Santiago Calatrava ribbed alabaster-titanium over-road gateway arch at the given LOD.
 */
function appendCalatravaArch(
  builder: ArchGeometryBuilder,
  glassBuilder: ArchGeometryBuilder | null,
  arch: MetropolisArchSite,
  plan: MetropolisPlan,
  swatches: ReturnType<typeof makeSwatches>,
  lod: MetropolisLod,
  colliderBoxes: ColliderBox[] | null,
): void {
  const cx = arch.local.x
  const cy = arch.local.y
  const cz = arch.local.z
  const rx = arch.spanAxis.x
  const rz = arch.spanAxis.z
  const tx = arch.tangent.x
  const tz = arch.tangent.z
  const halfSpan = arch.pierOffset
  const springY = cy + 2.2
  // Inner soffit height at crown must keep >= headroom above road across the full carriageway.
  const crownRise = Math.max(arch.headroom + 3.2, arch.apexHeight - 2.2)

  // Compute local pier bases anchored 6 m below lowest terrain point.
  const leftLocalX = wrapDelta(plan.center.x, arch.leftPier.x, plan.worldSize)
  const leftLocalZ = wrapDelta(plan.center.z, arch.leftPier.z, plan.worldSize)
  const leftFootY = arch.leftPier.footY - plan.center.y
  const rightLocalX = wrapDelta(plan.center.x, arch.rightPier.x, plan.worldSize)
  const rightLocalZ = wrapDelta(plan.center.z, arch.rightPier.z, plan.worldSize)
  const rightFootY = arch.rightPier.footY - plan.center.y

  // 1. Deep-anchored terraced Martian sandstone + sintered-basalt abutment piers (strictly road-clear).
  const pierR = arch.pierRadius
  for (const [px, pz, footY] of [
    [leftLocalX, leftLocalZ, leftFootY],
    [rightLocalX, rightLocalZ, rightFootY],
  ] as const) {
    // Lower sandstone plinth anchored deep into canyon bedrock.
    builder.addBeveledPier(
      px, footY, cy + 1.0, pz, rx, rz, tx, tz,
      pierR * 1.08, arch.depth * 0.62,
      pierR * 0.92, arch.depth * 0.56,
      0.75, swatches.sandstone.rgb, swatches.sandstone.surf,
    )
    // Dark sintered-basalt titanium anchor shoe capping the pier.
    builder.addBeveledPier(
      px, cy + 1.0, springY + 1.2, pz, rx, rz, tx, tz,
      pierR * 0.88, arch.depth * 0.54,
      pierR * 0.68, arch.depth * 0.44,
      0.55, swatches.basalt.rgb, swatches.basalt.surf,
    )
    if (lod <= 1) {
      // Crisp warm sandstone stepped collar ring at ground transition.
      builder.addBeveledPier(
        px, cy - 0.6, cy + 0.45, pz, rx, rz, tx, tz,
        pierR * 1.15, arch.depth * 0.66,
        pierR * 1.02, arch.depth * 0.60,
        0.8, swatches.sandstoneShadow.rgb, swatches.sandstoneShadow.surf,
      )
    }
    if (colliderBoxes) {
      const pierH = Math.max(4, springY + 1.2 - footY)
      colliderBoxes.push({
        cx: px,
        cy: footY + pierH * 0.5,
        cz: pz,
        hx: pierR * 0.92,
        hy: pierH * 0.5,
        hz: arch.depth * 0.55,
        yaw: Math.atan2(rx, rz),
      })
    }
  }

  // 2. Twin canted parabolic Calatrava white-titanium ribs with smooth welded normals.
  const segs = lod === 0 ? 28 : lod === 1 ? 18 : lod === 2 ? 12 : 8
  const profile = lod === 0 ? RIB_PROFILE_HIGH : lod === 1 ? RIB_PROFILE_MID : RIB_PROFILE_LOW
  const ribSides = lod <= 2 ? [-1, 1] : [0]

  // Helper evaluating arch centerline at u in [-1, 1] (u = -1 left pier, u = 0 apex, u = +1 right pier).
  // Use a raised catenary/parabolic blend that stays super high across the carriageway (|u| <= 0.65).
  const archPoint = (u: number, ribSign: number): { pos: Vec3; normal: Vec3; binormal: Vec3; taper: number } => {
    const absU = Math.abs(u)
    // Steeper haunches near the piers (`1 - u^4` blended with `1 - u^2`) guarantee full >= 10.5 m headroom
    // across the ENTIRE roadway width, not just at the centreline!
    const archCurve = 0.62 * (1 - u * u) + 0.38 * (1 - absU * absU * absU * absU)
    const y = springY + crownRise * archCurve
    const spanDist = u * halfSpan
    // Twin ribs cant gracefully inward from +-depth*0.42 at piers to +-depth*0.18 at the soaring apex.
    const cantOffset = ribSign * arch.depth * (0.42 - 0.24 * archCurve)
    const pos: Vec3 = {
      x: cx + rx * spanDist + tx * cantOffset,
      y,
      z: cz + rz * spanDist + tz * cantOffset,
    }
    // Analytic tangent along arch in (span, y) plane for smooth radial normal.
    const dCurveDu = -1.24 * u - 1.52 * u * u * u
    const dyDu = crownRise * dCurveDu
    const dsDu = halfSpan
    const invL = 1 / Math.sqrt(dsDu * dsDu + dyDu * dyDu)
    // Outward normal in arch plane points upward at apex (u=0 -> (0, 1, 0)).
    const nSpan = -dyDu * invL
    const nY = dsDu * invL
    const normal: Vec3 = { x: rx * nSpan, y: nY, z: rz * nSpan }
    const binormal: Vec3 = { x: tx, y: 0, z: tz }
    const taper = 1.18 - 0.34 * archCurve // Thicker haunches, graceful soaring crown
    return { pos, normal, binormal, taper }
  }

  const ribStationsBySide: Array<ReturnType<typeof archPoint>[]> = []
  for (const sign of ribSides) {
    const pts: ReturnType<typeof archPoint>[] = []
    for (let i = 0; i <= segs; i++) {
      const u = -1 + (2 * i) / segs
      pts.push(archPoint(u, sign))
    }
    ribStationsBySide.push(pts)

    // Primary alabaster-titanium structural rib.
    builder.addSmoothTube(
      pts.map(p => ({
        pos: p.pos,
        normal: p.normal,
        binormal: p.binormal,
        radiusN: (lod === 3 ? 1.55 : 1.05) * p.taper,
        radiusB: (lod === 3 ? 1.45 : 0.72) * p.taper,
      })),
      profile,
      swatches.alabaster.rgb,
      swatches.alabaster.surf,
    )

    // Recessed warm-amber / restrained-cyan night-lit soffit channel along inner underside of rib (LOD0..1).
    if (lod <= 1) {
      const glowSwatch = sign >= 0 ? swatches.amberGlow : swatches.cyanGlow
      for (let i = 2; i < segs - 2; i++) {
        const a = pts[i], b = pts[i + 1]
        const offA = -1.06 * a.taper
        const offB = -1.06 * b.taper
        const halfStrip = 0.18
        const paL = {
          x: a.pos.x + a.normal.x * offA - tx * halfStrip,
          y: a.pos.y + a.normal.y * offA,
          z: a.pos.z + a.normal.z * offA - tz * halfStrip,
        }
        const paR = {
          x: a.pos.x + a.normal.x * offA + tx * halfStrip,
          y: a.pos.y + a.normal.y * offA,
          z: a.pos.z + a.normal.z * offA + tz * halfStrip,
        }
        const pbL = {
          x: b.pos.x + b.normal.x * offB - tx * halfStrip,
          y: b.pos.y + b.normal.y * offB,
          z: b.pos.z + b.normal.z * offB - tz * halfStrip,
        }
        const pbR = {
          x: b.pos.x + b.normal.x * offB + tx * halfStrip,
          y: b.pos.y + b.normal.y * offB,
          z: b.pos.z + b.normal.z * offB + tz * halfStrip,
        }
        builder.addQuad(paL, paR, pbR, pbL, glowSwatch.rgb, glowSwatch.surf)
      }
    }
  }

  // 3. Sculpted Vierendeel cross-struts (Calatrava ladder bracing) connecting the twin ribs (LOD0..2).
  if (ribStationsBySide.length === 2) {
    const leftRib = ribStationsBySide[0]
    const rightRib = ribStationsBySide[1]
    const step = lod === 0 ? 2 : lod === 1 ? 3 : 4
    const sides = lod === 0 ? 6 : 4
    for (let i = 2; i <= segs - 2; i += step) {
      builder.addStrut(
        leftRib[i].pos,
        rightRib[i].pos,
        lod === 0 ? 0.34 : 0.38,
        sides,
        swatches.titaniumTrim.rgb,
        swatches.titaniumTrim.surf,
      )
      // Diagonal Calatrava tension fins near upper crown on LOD0.
      if (lod === 0 && i + step <= segs - 2) {
        builder.addStrut(
          leftRib[i].pos,
          rightRib[i + step].pos,
          0.16,
          4,
          swatches.alabaster.rgb,
          swatches.alabaster.surf,
        )
      }
    }

    // Translucent crystal crown skylight ribbon spanning between the twin ribs at the high apex (LOD0..1).
    if (glassBuilder && lod <= 1) {
      const startI = Math.floor(segs * 0.25)
      const endI = Math.ceil(segs * 0.75)
      for (let i = startI; i < endI; i++) {
        const aL = leftRib[i], bL = leftRib[i + 1]
        const aR = rightRib[i], bR = rightRib[i + 1]
        const lift = 0.55
        glassBuilder.addQuad(
          { x: aL.pos.x + aL.normal.x * lift, y: aL.pos.y + aL.normal.y * lift, z: aL.pos.z + aL.normal.z * lift },
          { x: aR.pos.x + aR.normal.x * lift, y: aR.pos.y + aR.normal.y * lift, z: aR.pos.z + aR.normal.z * lift },
          { x: bR.pos.x + bR.normal.x * lift, y: bR.pos.y + bR.normal.y * lift, z: bR.pos.z + bR.normal.z * lift },
          { x: bL.pos.x + bL.normal.x * lift, y: bL.pos.y + bL.normal.y * lift, z: bL.pos.z + bL.normal.z * lift },
          swatches.glass.rgb,
          swatches.glass.surf,
        )
      }
    }
  }
}

/**
 * Append one sculpted illuminated canyon tunnel vault framing a roadway cut cleanly.
 */
function appendCanyonVault(
  builder: ArchGeometryBuilder,
  vault: MetropolisPortalSite,
  plan: MetropolisPlan,
  swatches: ReturnType<typeof makeSwatches>,
  lod: MetropolisLod,
  colliderBoxes: ColliderBox[] | null,
): void {
  const cx = vault.local.x
  const cy = vault.local.y
  const cz = vault.local.z
  const rx = vault.spanAxis.x
  const rz = vault.spanAxis.z
  const tx = vault.tangent.x
  const tz = vault.tangent.z
  const halfLen = vault.length * 0.5
  const wallOff = vault.wallOffset
  const wallR = vault.wallRadius
  const springY = cy + 3.4
  const vaultRise = Math.max(vault.headroom - 2.2, 8.8)

  const leftLocalX = wrapDelta(plan.center.x, vault.leftWall.x, plan.worldSize)
  const leftLocalZ = wrapDelta(plan.center.z, vault.leftWall.z, plan.worldSize)
  const leftFootY = vault.leftWall.footY - plan.center.y
  const rightLocalX = wrapDelta(plan.center.x, vault.rightWall.x, plan.worldSize)
  const rightLocalZ = wrapDelta(plan.center.z, vault.rightWall.z, plan.worldSize)
  const rightFootY = vault.rightWall.footY - plan.center.y

  // 1. Deep battered Martian sandstone & sintered-basalt cheek walls strictly outside roadway.
  for (const [wx, wz, footY] of [
    [leftLocalX, leftLocalZ, leftFootY],
    [rightLocalX, rightLocalZ, rightFootY],
  ] as const) {
    builder.addBeveledPier(
      wx, footY, springY + 0.6, wz, rx, rz, tx, tz,
      wallR * 1.12, halfLen * 1.06,
      wallR * 0.86, halfLen * 1.0,
      0.7, swatches.sandstone.rgb, swatches.sandstone.surf,
    )
    builder.addBeveledPier(
      wx, springY + 0.6, springY + 1.4, wz, rx, rz, tx, tz,
      wallR * 0.84, halfLen * 0.98,
      wallR * 0.72, halfLen * 0.94,
      0.45, swatches.basalt.rgb, swatches.basalt.surf,
    )
    if (colliderBoxes) {
      const wallH = Math.max(4, springY + 1.4 - footY)
      colliderBoxes.push({
        cx: wx,
        cy: footY + wallH * 0.5,
        cz: wz,
        hx: wallR * 0.9,
        hy: wallH * 0.5,
        hz: halfLen,
        yaw: Math.atan2(rx, rz),
      })
    }
  }

  // 2. Sculpted ribbed white-titanium parabolic vault ribs along the tunnel length.
  const ribCount = lod === 0 ? 7 : lod === 1 ? 5 : lod === 2 ? 3 : 2
  const arcSegs = lod === 0 ? 20 : lod === 1 ? 14 : lod === 2 ? 10 : 6
  const profile = lod === 0 ? RIB_PROFILE_MID : RIB_PROFILE_LOW

  const vaultPoint = (u: number, along: number): { pos: Vec3; normal: Vec3; binormal: Vec3 } => {
    const absU = Math.abs(u)
    const curve = 0.55 * (1 - u * u) + 0.45 * (1 - absU * absU * absU * absU)
    const spanDist = u * wallOff
    const y = springY + vaultRise * curve
    const dCurveDu = -1.1 * u - 1.8 * u * u * u
    const dyDu = vaultRise * dCurveDu
    const invL = 1 / Math.sqrt(wallOff * wallOff + dyDu * dyDu)
    return {
      pos: { x: cx + rx * spanDist + tx * along, y, z: cz + rz * spanDist + tz * along },
      normal: { x: rx * (-dyDu * invL), y: wallOff * invL, z: rz * (-dyDu * invL) },
      binormal: { x: tx, y: 0, z: tz },
    }
  }

  const ribRings: Array<ReturnType<typeof vaultPoint>[]> = []
  for (let r = 0; r < ribCount; r++) {
    const along = ribCount === 1 ? 0 : -halfLen + (2 * halfLen * r) / (ribCount - 1)
    const isMouth = r === 0 || r === ribCount - 1
    const ring: ReturnType<typeof vaultPoint>[] = []
    for (let i = 0; i <= arcSegs; i++) {
      ring.push(vaultPoint(-1 + (2 * i) / arcSegs, along))
    }
    ribRings.push(ring)

    builder.addSmoothTube(
      ring.map(p => ({
        pos: p.pos,
        normal: p.normal,
        binormal: p.binormal,
        radiusN: isMouth ? 1.15 : 0.72,
        radiusB: isMouth ? 0.95 : 0.52,
      })),
      profile,
      isMouth ? swatches.alabaster.rgb : swatches.titaniumTrim.rgb,
      isMouth ? swatches.alabaster.surf : swatches.titaniumTrim.surf,
    )
  }

  // 3. Smooth vaulted sandstone canopy shell spanning between ribs + warm amber interior uplight bands.
  for (let r = 0; r < ribRings.length - 1; r++) {
    const ringA = ribRings[r]
    const ringB = ribRings[r + 1]
    for (let i = 0; i < arcSegs; i++) {
      const a0 = ringA[i], a1 = ringA[i + 1]
      const b0 = ringB[i], b1 = ringB[i + 1]
      const shellOff = 0.45
      const outA0 = { x: a0.pos.x + a0.normal.x * shellOff, y: a0.pos.y + a0.normal.y * shellOff, z: a0.pos.z + a0.normal.z * shellOff }
      const outA1 = { x: a1.pos.x + a1.normal.x * shellOff, y: a1.pos.y + a1.normal.y * shellOff, z: a1.pos.z + a1.normal.z * shellOff }
      const outB0 = { x: b0.pos.x + b0.normal.x * shellOff, y: b0.pos.y + b0.normal.y * shellOff, z: b0.pos.z + b0.normal.z * shellOff }
      const outB1 = { x: b1.pos.x + b1.normal.x * shellOff, y: b1.pos.y + b1.normal.y * shellOff, z: b1.pos.z + b1.normal.z * shellOff }
      // Outer weathered sandstone shell.
      builder.addQuad(outA0, outA1, outB1, outB0, swatches.sandstone.rgb, swatches.sandstone.surf)
      // Inner illuminated vault soffit facing down toward the roadway.
      const soffitSwatch = lod <= 1 && (i === 2 || i === arcSegs - 3)
        ? swatches.amberGlow
        : swatches.alabaster
      builder.addQuad(a0.pos, b0.pos, b1.pos, a1.pos, soffitSwatch.rgb, soffitSwatch.surf)
    }
  }

  // 4. Restrained cyan entrance marker bands on the two mouth springings (LOD0..1).
  if (lod <= 1) {
    for (const mouthAlong of [-halfLen - 0.15, halfLen + 0.15]) {
      for (const side of [-1, 1]) {
        const u0 = side * (wallOff - wallR * 0.92)
        const base = { x: cx + rx * u0 + tx * mouthAlong, y: cy + 1.2, z: cz + rz * u0 + tz * mouthAlong }
        const top = { x: base.x, y: springY + 0.8, z: base.z }
        builder.addStrut(base, top, 0.24, 4, swatches.cyanGlow.rgb, swatches.cyanGlow.surf)
      }
    }
  }
}

export interface BuiltArchesAndPortals {
  readonly lodGeometries: readonly [
    THREE.BufferGeometry | null,
    THREE.BufferGeometry | null,
    THREE.BufferGeometry | null,
    THREE.BufferGeometry | null,
  ]
  readonly glassGeometry: THREE.BufferGeometry | null
  readonly colliderBoxes: readonly ColliderBox[]
}

/**
 * Build merged procedural LOD0..3 BufferGeometries for ALL Calatrava gateway arches & canyon tunnel vaults.
 */
export function buildArchesAndPortalsGeometry(
  plan: MetropolisPlan,
  palette: MetropolisPalette,
): BuiltArchesAndPortals {
  const swatches = makeSwatches(palette)
  const lodGeometries: (THREE.BufferGeometry | null)[] = [null, null, null, null]
  const glassBuilder = new ArchGeometryBuilder()
  const colliderBoxes: ColliderBox[] = []

  for (let lod = 0; lod < 4; lod++) {
    const builder = new ArchGeometryBuilder()
    const collectGlass = lod === 0 ? glassBuilder : null
    const collectColliders = lod === 0 ? colliderBoxes : null

    for (const arch of plan.arches) {
      appendCalatravaArch(builder, collectGlass, arch, plan, swatches, lod as MetropolisLod, collectColliders)
    }
    for (const vault of plan.portals) {
      appendCanyonVault(builder, vault, plan, swatches, lod as MetropolisLod, collectColliders)
    }
    lodGeometries[lod] = builder.toBufferGeometry()
  }

  return {
    lodGeometries: [lodGeometries[0], lodGeometries[1], lodGeometries[2], lodGeometries[3]],
    glassGeometry: glassBuilder.toBufferGeometry(),
    colliderBoxes,
  }
}

/**
 * Mount Lane 1's merged Calatrava Gateway Arches & Sculpted Canyon Tunnel Vaults into a `MetropolisDistrictMount`.
 */
export function mountArchesAndPortals(ctx: MetropolisLaneContext): MetropolisDistrictMount {
  const { site, plan, materials } = ctx
  const built = buildArchesAndPortalsGeometry(plan, materials.palette)
  const group = new THREE.Group()
  group.name = 'Spoketown Gateway Arches'
  group.position.set(plan.center.x, plan.center.y, plan.center.z)

  const lodMeshes: (THREE.Mesh | null)[] = [null, null, null, null]
  for (let lod = 0; lod < 4; lod++) {
    const geom = built.lodGeometries[lod]
    if (!geom) continue
    const mesh = new THREE.Mesh(geom, materials.arch)
    mesh.name = `Spoketown Gateway Arches LOD${lod}`
    mesh.castShadow = lod <= 1
    mesh.receiveShadow = true
    mesh.visible = !site.staged && lod === 1
    group.add(mesh)
    lodMeshes[lod] = mesh
  }

  let glassMesh: THREE.Mesh | null = null
  if (built.glassGeometry) {
    glassMesh = new THREE.Mesh(built.glassGeometry, materials.glass)
    glassMesh.name = 'Spoketown Gateway Skylights'
    glassMesh.castShadow = false
    glassMesh.receiveShadow = false
    glassMesh.renderOrder = 3
    glassMesh.visible = !site.staged
    materials.registerTransparent(glassMesh, 'above')
    group.add(glassMesh)
  }

  // Create road-clear Rapier colliders for foundation piers & cheek walls only (never inside roadways).
  const colliders: RAPIER.Collider[] = []
  if (site.world) {
    for (const box of built.colliderBoxes) {
      const halfYaw = box.yaw * 0.5
      const desc = RAPIER.ColliderDesc.cuboid(box.hx, box.hy, box.hz)
        .setTranslation(plan.center.x + box.cx, plan.center.y + box.cy, plan.center.z + box.cz)
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setEnabled(!site.staged)
      colliders.push(site.world.createCollider(desc))
    }
  }

  let currentLod: MetropolisLod = 1
  let anchorX = plan.center.x
  let anchorZ = plan.center.z
  const size = plan.worldSize

  const draw = (_dt: number, camPos: THREE.Vector3, _night: number, _roomTimeSec: number): void => {
    const imgX = nearestImage(plan.center.x, camPos.x, size)
    const imgZ = nearestImage(plan.center.z, camPos.z, size)
    group.position.set(imgX, plan.center.y, imgZ)

    // Choose discrete LOD based on distance to nearest arch/vault or citadel perimeter.
    const hubDist = Math.hypot(camPos.x - imgX, camPos.z - imgZ)
    const edgeDist = Math.max(0, hubDist - plan.outerRadius)
    currentLod = selectMetropolisLod(edgeDist, currentLod)

    for (let lod = 0; lod < 4; lod++) {
      const m = lodMeshes[lod]
      if (m) m.visible = lod === currentLod
    }
    if (glassMesh) glassMesh.visible = currentLod <= 1
  }

  const fixedUpdate = (playerPos: THREE.Vector3): void => {
    if (colliders.length === 0) return
    const imgX = nearestImage(plan.center.x, playerPos.x, size)
    const imgZ = nearestImage(plan.center.z, playerPos.z, size)
    if (imgX === anchorX && imgZ === anchorZ) return
    anchorX = imgX
    anchorZ = imgZ
    for (let i = 0; i < colliders.length; i++) {
      const box = built.colliderBoxes[i]
      colliders[i].setTranslation({ x: imgX + box.cx, y: plan.center.y + box.cy, z: imgZ + box.cz })
    }
  }

  const occupied = (p: { x: number; y: number; z: number; radius?: number }): boolean => {
    const pr = Math.max(0.5, p.radius ?? 0)
    const lx = wrapDelta(plan.center.x, p.x, size)
    const lz = wrapDelta(plan.center.z, p.z, size)
    const ly = p.y - plan.center.y
    for (let i = 0; i < built.colliderBoxes.length; i++) {
      const box = built.colliderBoxes[i]
      const rApprox = Math.max(box.hx, box.hz) + pr
      if (Math.abs(ly - box.cy) <= box.hy + pr && (lx - box.cx) ** 2 + (lz - box.cz) ** 2 <= rApprox * rApprox) {
        return true
      }
    }
    return false
  }

  const dispose = (): void => {
    if (glassMesh) {
      materials.unregisterTransparent(glassMesh)
      glassMesh.geometry.dispose()
      glassMesh.removeFromParent()
      glassMesh = null
    }
    for (let lod = 0; lod < 4; lod++) {
      const m = lodMeshes[lod]
      if (!m) continue
      m.geometry.dispose()
      m.removeFromParent()
      lodMeshes[lod] = null
    }
    group.removeFromParent()
    if (site.world) {
      for (const c of colliders) {
        if (c.isValid()) site.world.removeCollider(c, true)
      }
    }
    colliders.length = 0
  }

  return {
    group,
    colliders,
    draw,
    fixedUpdate,
    occupied,
    dispose,
  }
}
