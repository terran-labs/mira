/**
 * Renders procedural 3D rock hood/arch overlays over mountain spring caves (`data.caves`)
 * and maintains their wrapped primitive Rapier colliders.
 *
 * Uses one persistent `MeshStandardNodeMaterial` wired to `TerrainMaterial.groundColour(...)`
 * (when provided) modulated by interior ambient occlusion so exterior rock strata, hues, and
 * snow caps match the surrounding mountain seamlessly without rebuilding shaders on quality changes.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, normalGeometry, positionLocal, positionView, positionWorld, select, sin, smoothstep as nodeEase, uniform, vec2, vec3 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { fastNoise3 as mx_noise_float } from '../../core/shaderF16'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import type { TerrainMaterial } from './material'
import { smoothstep } from './noise'
import { paletteFor } from './palettes'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'
import {
  caveReliefNoise,
  worldSpringCaveGlow,
  worldSpringCaves,
  type SpringCavePlacement,
} from './springCaveLayout'
import { buildSpringHood } from './caves/hoodVolume'
import { type CaveRock, caveRockGeometry } from './caves/rockMaterial'
import { freezeMatrix } from '../staticMatrix'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

interface CaveEntry {
  placement: SpringCavePlacement
  mesh: THREE.Mesh
  fountain?: THREE.Mesh
  colliders: PlacedCollider[]
  colTileX: number
  colTileZ: number
  /** Height the mesh is placed at: the cave's floor for the shell, 0 for a welded hood (world heights). */
  baseY: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  shDSq: number
}

interface GridNode {
  x: number
  y: number
  z: number
  cr: number
  cg: number
  cb: number
  ao: number
  g: number
  vol: number
  nx: number
  ny: number
  nz: number
}

const R_SEGS = 8
const A_SEGS = 16
const CAVE_COS_A = Array.from({ length: A_SEGS + 1 }, (_, a) => Math.cos(Math.PI * (1 - a / A_SEGS)))
const CAVE_SIN_A = Array.from({ length: A_SEGS + 1 }, (_, a) => Math.sin(Math.PI * (1 - a / A_SEGS)))

function makeNode(
  x: number,
  y: number,
  z: number,
  cr: number,
  cg: number,
  cb: number,
  ao: number,
  g: number,
  vol: number,
): GridNode {
  return { x, y, z, cr, cg, cb, ao, g, vol, nx: 0, ny: 0, nz: 0 }
}

function accumulateTriNormal(a: GridNode, b: GridNode, c: GridNode): void {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z
  const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  a.nx += nx; a.ny += ny; a.nz += nz
  b.nx += nx; b.ny += ny; b.nz += nz
  c.nx += nx; c.ny += ny; c.nz += nz
}

function accumulateQuadNormals(p0: GridNode, p1: GridNode, p2: GridNode, p3: GridNode): void {
  accumulateTriNormal(p0, p1, p2)
  accumulateTriNormal(p0, p2, p3)
}

function pushNorm(nor: number[], v: GridNode): void {
  const l = Math.sqrt(v.nx * v.nx + v.ny * v.ny + v.nz * v.nz)
  if (l > 1e-8) { const inv = 1 / l; nor.push(v.nx * inv, v.ny * inv, v.nz * inv) }
  else nor.push(0, 1, 0)
}

function emitSmoothTri(
  pos: number[],
  nor: number[],
  col: number[],
  aoArr: number[],
  glow: number[],
  volArr: number[],
  a: GridNode,
  b: GridNode,
  c: GridNode,
): void {
  pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
  pushNorm(nor, a); pushNorm(nor, b); pushNorm(nor, c)
  col.push(a.cr, a.cg, a.cb, b.cr, b.cg, b.cb, c.cr, c.cg, c.cb)
  aoArr.push(a.ao, b.ao, c.ao)
  glow.push(a.g, b.g, c.g)
  volArr.push(a.vol, b.vol, c.vol)
}

function emitSmoothQuad(
  pos: number[],
  nor: number[],
  col: number[],
  aoArr: number[],
  glow: number[],
  volArr: number[],
  p0: GridNode,
  p1: GridNode,
  p2: GridNode,
  p3: GridNode,
): void {
  emitSmoothTri(pos, nor, col, aoArr, glow, volArr, p0, p1, p2)
  emitSmoothTri(pos, nor, col, aoArr, glow, volArr, p0, p2, p3)
}

function emitFlatTri(
  pos: number[],
  nor: number[],
  col: number[],
  aoArr: number[],
  glow: number[],
  volArr: number[],
  a: GridNode,
  b: GridNode,
  c: GridNode,
): void {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z
  const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz)
  if (l < 1e-8) return
  const inv = 1 / l
  nx *= inv; ny *= inv; nz *= inv
  pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
  nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
  col.push(a.cr, a.cg, a.cb, b.cr, b.cg, b.cb, c.cr, c.cg, c.cb)
  aoArr.push(a.ao, b.ao, c.ao)
  glow.push(a.g, b.g, c.g)
  volArr.push(a.vol, b.vol, c.vol)
}

/** Build smooth, hillside-embedded rock hood BufferGeometry for a spring cave. */
export function buildCaveHoodGeometry(
  cave: SpringCavePlacement,
  sampler: HeightSampler,
  look: number,
  snowHeight: number,
): THREE.BufferGeometry {
  const pal = paletteFor(look)
  const deepDark = new THREE.Color(pal.darkRockA)
  const rockDark = new THREE.Color(pal.rockDark)
  const rockLit = new THREE.Color(pal.rockLight)
  const snowCol = new THREE.Color(pal.snow)

  const terrainOut = { groundY: 0, vol: 0 }
  const sampleLocalTerrain = (lx: number, lz: number): { groundY: number; vol: number } => {
    const wx = cave.x + lx * cave.dirZ + lz * cave.dirX
    const wz = cave.z - lx * cave.dirX + lz * cave.dirZ
    terrainOut.groundY = sampler.heightAt(wx, wz) - cave.y
    terrainOut.vol = sampleGrid(sampler.data, sampler.data.volcanic, wx, wz)
    return terrainOut
  }

  const streamDrop = Math.min(0, cave.frontSurfaceY - cave.surfaceY)
  const inner: GridNode[][] = []
  const outer: GridNode[][] = []

  for (let r = 0; r <= R_SEGS; r++) {
    const rt = r / R_SEGS
    const innerRow: GridNode[] = []
    const outerRow: GridNode[] = []

    const innerDrop = streamDrop * 0.55 * rt
    const chamberExpand = cave.chamberRadius / Math.max(1, cave.halfWidth)
    const widthScale = r === 0 ? chamberExpand * 0.78 : chamberExpand + (1.0 - chamberExpand) * smoothstep(0.18, 0.72, rt)
    const heightExpand = cave.chamberHeight / Math.max(1, cave.archHeight)
    const archScale = r === 0 ? heightExpand * 0.72 : heightExpand + (1.0 - heightExpand) * smoothstep(0.18, 0.72, rt) - 0.05 * smoothstep(0.8, 1, rt)
    const outerThickScale = 1.15 - 0.55 * smoothstep(0.4, 1, rt)
    const depthAO = 0.14 + 0.46 * smoothstep(0, 0.9, rt)
    const inR = deepDark.r + (rockDark.r - deepDark.r) * depthAO
    const inG = deepDark.g + (rockDark.g - deepDark.g) * depthAO
    const inB = deepDark.b + (rockDark.b - deepDark.b) * depthAO
    const glowScale = 1 - 0.55 * smoothstep(0.65, 1, rt)
    const backButtress = 1 - smoothstep(0.35, 0.95, rt)
    const skirtRt = smoothstep(0.0, 0.36, rt)
    const roofHeight = Math.max(cave.archHeight, cave.chamberHeight) + cave.roofThick * (1.1 - 0.5 * rt)
    const ozBase = -(cave.depthBack + 3.5) + (cave.depthFront + 0.25 + cave.depthBack + 3.5) * rt
    const baseWallThick = cave.wallThick * outerThickScale

    for (let a = 0; a <= A_SEGS; a++) {
      const cosA = CAVE_COS_A[a]
      const sinA = CAVE_SIN_A[a]
      const isFoot = a === 0 || a === A_SEGS

      // Inner cavern tunnel and expanded secret spring chamber vertices
      const crag = caveReliefNoise(cosA * 1.4 + rt * 1.7, sinA * 1.3, rt * 2.1, cave.seed)
      const browJut = r === R_SEGS ? crag * 0.85 : crag * 0.42
      const rearZ = -cave.depthBack - sinA * 0.55
      const iz = r === 0 ? rearZ : rearZ + (cave.depthFront - rearZ) * rt + browJut

      const ix = cosA * cave.halfWidth * widthScale * (1 + (isFoot ? 0 : crag * 0.09))
      const innerTerrain = sampleLocalTerrain(ix, iz)
      const localTerrainI = innerTerrain.groundY
      let iy = isFoot
        ? Math.min(-1.8 + innerDrop, localTerrainI - 2.5)
        : sinA * cave.archHeight * archScale + innerDrop + crag * 0.45 * Math.min(1, sinA * 2)
      if (!isFoot && r > 0 && sinA > 0.45) {
        iy = Math.max(iy, 4.8 + innerDrop)
      }

      const glowMag = (0.5 + 0.5 * (1 - sinA * 0.65)) * glowScale
      const glowVal = cave.hot ? glowMag : -0.16 * glowMag * (1 - smoothstep(0.3, 0.72, rt)) * (1 - sinA)
      innerRow.push(makeNode(ix, iy, iz, inR, inG, inB, depthAO, glowVal, innerTerrain.vol))

      // Outer hillside rock hood vertices with compact portal shoulders buried into the slope
      const oneMinusSinA = 1 - sinA
      const sideFlare = oneMinusSinA * oneMinusSinA * 5.0 * backButtress
      const oCrag = caveReliefNoise(cosA * 1.9 + rt * 1.4 + 3.1, sinA * 1.7, rt * 1.8, cave.seed + 13)
      const wThick = baseWallThick + sideFlare
      const ox = cosA * (cave.halfWidth + wThick + oCrag * 0.9 * (isFoot ? 0.4 : 1))
      const oz = ozBase + browJut * rt
        + (r === 0 || r === R_SEGS ? 0 : oCrag * 0.6)

      const outerTerrain = sampleLocalTerrain(ox, oz)
      const localTerrainO = outerTerrain.groundY
      const skirtY = Math.min(localTerrainO - 1.8, iy - 0.4)
      const archDomeY = Math.max(
        iy + 0.85,
        sinA * roofHeight + innerDrop * 0.25 + oCrag * 0.65 * sinA,
      )
      const skirtBlend = 1 - smoothstep(0.12, 0.52, sinA) * skirtRt
      let oy = archDomeY * (1 - skirtBlend) + skirtY * skirtBlend
      if (isFoot) {
        oy = Math.min(oy, localTerrainO - 2.2, iy - 0.5)
      } else if (sinA >= 0.48) {
        oy = Math.max(oy, iy + 0.65)
      }

      const litT = 0.25 + 0.55 * sinA
      let outR = rockDark.r + (rockLit.r - rockDark.r) * litT
      let outG = rockDark.g + (rockLit.g - rockDark.g) * litT
      let outB = rockDark.b + (rockLit.b - rockDark.b) * litT
      if (sinA > 0.55 && cave.y + oy > snowHeight) {
        const st = Math.min(0.85, smoothstep(snowHeight, snowHeight + 35, cave.y + oy) * (sinA - 0.45))
        outR += (snowCol.r - outR) * st
        outG += (snowCol.g - outG) * st
        outB += (snowCol.b - outB) * st
      }
      outerRow.push(makeNode(ox, oy, oz, outR, outG, outB, 1.0, 0, outerTerrain.vol))
    }

    inner.push(innerRow)
    outer.push(outerRow)
  }

  // Beveled mid-ring along front portal lip (`r = R_SEGS`) joining inner -> rim -> outer.
  const rim: GridNode[] = []
  for (let a = 0; a <= A_SEGS; a++) {
    const pIn = inner[R_SEGS][a]
    const pOut = outer[R_SEGS][a]
    const crag = caveReliefNoise(a * 0.45, pIn.y * 0.2, pIn.z * 0.2, cave.seed + 29)
    const sinA = CAVE_SIN_A[a]
    const rx = (pIn.x + pOut.x) * 0.5
    const ry = a === 0 || a === A_SEGS ? Math.min(pIn.y, pOut.y) : (pIn.y + pOut.y) * 0.5 + 0.2 * sinA
    const jut = (0.35 + 0.2 * crag) * smoothstep(0.05, 0.45, sinA) + 0.12
    const rz = Math.max(pIn.z, pOut.z) + jut
    const rimT = 0.4 * sinA
    const rimR = rockDark.r + (rockLit.r - rockDark.r) * rimT
    const rimG = rockDark.g + (rockLit.g - rockDark.g) * rimT
    const rimB = rockDark.b + (rockLit.b - rockDark.b) * rimT
    const rVol = (pIn.vol + pOut.vol) * 0.5
    rim.push(makeNode(rx, ry, rz, rimR, rimG, rimB, 0.86, cave.hot ? pIn.g * 0.35 : 0, rVol))
  }

  // Accumulate smooth vertex normals over continuous patches.
  for (let r = 0; r < R_SEGS; r++) {
    for (let a = 0; a < A_SEGS; a++) {
      accumulateQuadNormals(outer[r][a], outer[r + 1][a], outer[r + 1][a + 1], outer[r][a + 1])
      accumulateQuadNormals(inner[r][a], inner[r][a + 1], inner[r + 1][a + 1], inner[r + 1][a])
    }
  }
  for (let a = 0; a < A_SEGS; a++) {
    accumulateQuadNormals(inner[R_SEGS][a], inner[R_SEGS][a + 1], rim[a + 1], rim[a])
    accumulateQuadNormals(rim[a], rim[a + 1], outer[R_SEGS][a + 1], outer[R_SEGS][a])
  }

  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const aoArr: number[] = []
  const glow: number[] = []
  const volArr: number[] = []

  // Emit outer hillside shell, inner tunnel vault, and beveled front rim.
  for (let r = 0; r < R_SEGS; r++) {
    for (let a = 0; a < A_SEGS; a++) {
      emitSmoothQuad(pos, nor, col, aoArr, glow, volArr, outer[r][a], outer[r + 1][a], outer[r + 1][a + 1], outer[r][a + 1])
      emitSmoothQuad(pos, nor, col, aoArr, glow, volArr, inner[r][a], inner[r][a + 1], inner[r + 1][a + 1], inner[r + 1][a])
    }
  }
  for (let a = 0; a < A_SEGS; a++) {
    emitSmoothQuad(pos, nor, col, aoArr, glow, volArr, inner[R_SEGS][a], inner[R_SEGS][a + 1], rim[a + 1], rim[a])
    emitSmoothQuad(pos, nor, col, aoArr, glow, volArr, rim[a], rim[a + 1], outer[R_SEGS][a + 1], outer[R_SEGS][a])
  }

  // Solid recessed rear bulkhead sealing the far back of the secret chamber (`+Z` forward normals).
  let minBackFloor = Math.min(-2.5, inner[0][0].y, inner[0][A_SEGS].y)
  for (const lz of [-cave.depthBack, -cave.poolCenterBack, 0, Math.min(1.5, cave.depthFront * 0.5)]) {
    for (const lx of [-cave.chamberRadius, 0, cave.chamberRadius]) {
      minBackFloor = Math.min(minBackFloor, sampleLocalTerrain(lx, lz).groundY - 2.5)
    }
  }
  const rearVol = sampleLocalTerrain(0, -cave.depthBack).vol
  const rearHub = makeNode(
    0,
    Math.min(2.6, cave.chamberHeight * 0.34),
    -(cave.depthBack + 0.8),
    deepDark.r, deepDark.g, deepDark.b,
    0.14,
    cave.hot ? 0.95 : -0.62,
    rearVol,
  )
  for (let a = 0; a < A_SEGS; a++) {
    emitFlatTri(pos, nor, col, aoArr, glow, volArr, rearHub, inner[0][a + 1], inner[0][a])
  }
  const footY = Math.min(minBackFloor, inner[0][0].y - 0.5, inner[0][A_SEGS].y - 0.5)
  const footL = makeNode(inner[0][0].x, footY, inner[0][0].z, rearHub.cr, rearHub.cg, rearHub.cb, 0.14, rearHub.g, inner[0][0].vol)
  const footR = makeNode(inner[0][A_SEGS].x, footY, inner[0][A_SEGS].z, rearHub.cr, rearHub.cg, rearHub.cb, 0.14, rearHub.g, inner[0][A_SEGS].vol)
  emitFlatTri(pos, nor, col, aoArr, glow, volArr, footL, footR, rearHub)
  emitFlatTri(pos, nor, col, aoArr, glow, volArr, inner[0][0], footL, rearHub)
  emitFlatTri(pos, nor, col, aoArr, glow, volArr, footR, inner[0][A_SEGS], rearHub)

  for (let i = 0; i < pos.length; i++) {
    if (!Number.isFinite(pos[i])) pos[i] = 0
    if (!Number.isFinite(nor[i])) nor[i] = i % 3 === 1 ? 1 : 0
    if (!Number.isFinite(col[i])) col[i] = 0.3
  }
  for (let i = 0; i < aoArr.length; i++) {
    if (!Number.isFinite(aoArr[i])) aoArr[i] = 1
    if (!Number.isFinite(glow[i])) glow[i] = 0
    const v = volArr[i]
    volArr[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0
  }

  const g = new THREE.BufferGeometry()
  g.name = 'spring-cave-hood'
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setAttribute('caveAO', new THREE.Float32BufferAttribute(aoArr, 1))
  g.setAttribute('caveGlow', new THREE.Float32BufferAttribute(glow, 1))
  g.setAttribute('volcanic', new THREE.Float32BufferAttribute(volArr, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

export class SpringCaves implements System {
  private readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly lavaGlow = uniform(1)
  private readonly clock = uniform(0)
  private fountainGeometry?: THREE.BufferGeometry
  private fountainMaterial?: THREE.MeshBasicNodeMaterial
  private readonly entries: CaveEntry[] = []
  private drawDistance = 1600
  private enabled: boolean = Boolean(worldSpringCaves.value)
  private lastPlaceCamX = NaN
  private lastPlaceCamZ = NaN
  private lastPlaceHx = NaN
  private lastPlaceHz = NaN
  private lastPlaceInvR = NaN
  private lastPlaceEyeMargin = NaN
  private lastPlaceDraw = NaN
  private lastPlaceEnabled = false

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly look?: TerrainMaterial,
    /** The world's cave rock, for hoods welded into their slope (`terrain.caves`). Not owned here. */
    private readonly caveRock?: CaveRock,
  ) {
    this.group.name = 'spring-caves'
    this.group.visible = this.enabled

    const p = positionWorld
    const invHermite = (x: THREE.Node<'float'>, hi: number, invSpan: number): THREE.Node<'float'> => {
      const s = float(hi).sub(x).mul(invSpan).clamp(0, 1).toVar()
      return s.mul(s).mul(float(3).sub(s.mul(2)))
    }
    const vCaveFade = Fn(() => {
      const out = vec2(0, 0).toVar()
      const d2 = positionView.dot(positionView).toVar()
      If(d2.lessThan(78400), () => {
        If(d2.lessThanEqual(3600), () => {
          out.assign(vec2(1, 1))
        }).ElseIf(d2.lessThan(14400), () => {
          out.assign(vec2(1, invHermite(d2.sqrt(), 120, 1 / 60)))
        }).ElseIf(d2.lessThanEqual(22500), () => {
          out.assign(vec2(1, 0))
        }).Else(() => {
          out.assign(vec2(invHermite(d2.sqrt(), 280, 1 / 130), 0))
        })
      })
      return out
    })().toVarying('vCaveFade')
    const grain = Fn(() => {
      const g = float(0.94).toVar()
      const wCoarse = vCaveFade.x.toVar()
      If(wCoarse.greaterThan(0.001), () => {
        g.addAssign(mx_noise_float(p.mul(0.55)).mul(0.08).mul(wCoarse))
        const wFine = vCaveFade.y.toVar()
        If(wFine.greaterThan(0.001), () => {
          g.addAssign(mx_noise_float(p.mul(1.6)).mul(0.04).mul(wFine))
        })
      })
      return g
    })().toVar()

    const mat = new THREE.MeshStandardNodeMaterial({
      vertexColors: !look,
      roughness: 0.92,
      metalness: 0,
    })
    const ao = attribute<'float'>('caveAO', 'float')
    const volcanic = attribute<'float'>('volcanic', 'float')
    mat.colorNode = look
      ? look.groundColour(p, normalGeometry.y, volcanic).mul(ao).mul(grain)
      : attribute<'vec3'>('color', 'vec3').mul(ao).mul(grain)
    const caveGlowAttr = attribute<'float'>('caveGlow', 'float')
    mat.emissiveNode = Fn(() => {
      const out = vec3(0).toVar()
      const glow = caveGlowAttr.mul(this.lavaGlow).toVar()
      const mag = glow.abs().toVar()
      // Outer cave hoods have caveGlow == 0; positive glow is lava magma, negative is bioluminescent water spring (#519).
      If(mag.greaterThan(0.001), () => {
        const pulse = sin(this.clock.mul(1.5).add(p.x.mul(0.22)).add(p.z.mul(0.19))).mul(0.12).add(0.94)
        const tint = select(glow.greaterThan(0), vec3(1.25, 0.28, 0.03), vec3(0.16, 0.88, 1.05))
        out.assign(tint.mul(mag).mul(pulse))
      })
      return out
    })()
    applyCurve(mat)
    this.material = mat

    // Placed once and re-seated across the seam in update(): kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private clear(): void {
    for (const entry of this.entries) {
      this.group.remove(entry.mesh)
      if (entry.fountain) {
        unregisterAcrossWater(entry.fountain)
        this.group.remove(entry.fountain)
        retire(entry.fountain)
      }
      entry.mesh.geometry.dispose()
      retire(entry.mesh)
      for (const c of entry.colliders) {
        if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
      }
    }
    this.entries.length = 0
  }

  private addFountain(c: SpringCavePlacement): THREE.Mesh | undefined {
    if (c.hot) return undefined
    if (!this.fountainGeometry || !this.fountainMaterial) {
      const jet = new THREE.LatheGeometry([new THREE.Vector2(0.13, 0.02), new THREE.Vector2(0.085, 0.47), new THREE.Vector2(0.025, 0.85), new THREE.Vector2(0, 0.98)], 9)
      const ripple = new THREE.CircleGeometry(1.45, 24).rotateX(-Math.PI / 2)
      this.fountainGeometry = mergeGeometries([jet, ripple])!
      jet.dispose()
      ripple.dispose()
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
      m.name = 'spring-jet-and-ripples'
      m.forceSinglePass = true
      m.colorNode = vec3(0.47, 0.71, 0.73)
      const p = positionLocal
      const radius = p.xz.length()
      const wave = radius.mul(3).sub(this.clock.mul(1.5)).fract().sub(0.5).abs()
      const ring = float(1).sub(nodeEase(0.02, 0.12, wave)).mul(float(1).sub(nodeEase(0.32, 1.45, radius))).mul(0.33)
      const jetFade = float(1).sub(nodeEase(0.25, 0.98, p.y))
      const flow = sin(p.y.mul(18).sub(this.clock.mul(13))).mul(0.12).add(0.32)
      m.opacityNode = select(p.y.greaterThan(0.01), jetFade.mul(flow), ring)
      applyCurve(m)
      this.fountainMaterial = m
    }
    const mesh = new THREE.Mesh(this.fountainGeometry, this.fountainMaterial)
    mesh.name = 'spring-fountain'
    mesh.position.set(c.poolX, c.surfaceY + 0.035, c.poolZ)
    freezeMatrix(mesh)
    markStaticCurveTree(mesh)
    registerAcrossWater(mesh, 'above')
    this.group.add(mesh)
    return mesh
  }

  rebuild(): void {
    this.clear()
    const caves = this.sampler.data.caves ?? []
    if (!caves.length) return

    const d = this.sampler.data
    const line = d.settings.snowLine
    const snowHeight = line >= 2 ? 1e6 : d.layout.summitHeight * line
    const lookIdx = d.settings.look
    this.enabled = Boolean(worldSpringCaves.value)
    this.group.visible = this.enabled

    // Issue 288: with terrain.caves on, each hood is grown out of its slope from one rock field
    // (caves/hoodVolume.ts) and collides as the triangles that are drawn.
    this.joinGap = 0
    if (d.settings.caves && this.caveRock) {
      for (const c of caves) this.addWelded(c)
      markStaticCurveTree(this.group)
      this.lastPlaceCamX = NaN
      this.place()
      return
    }

    for (const c of caves) {
      const geometry = buildCaveHoodGeometry(c, this.sampler, lookIdx, snowHeight)
      const mesh = new THREE.Mesh(geometry, this.material)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.name = 'spring-cave'
      const yaw = Math.atan2(c.dirX, c.dirZ)
      mesh.rotation.y = yaw
      mesh.position.set(c.x, c.y, c.z)
      freezeMatrix(mesh)
      this.group.add(mesh)

      // Primitive Rapier cuboids for side buttresses, overhead roof arch, and rear chamber bulkhead.
      const qHalf = Math.sin(yaw * 0.5)
      const qW = Math.cos(yaw * 0.5)
      const cosY = Math.cos(yaw)
      const sinY = Math.sin(yaw)

      const tunnelHalfLen = (c.depthFront + c.poolCenterBack) * 0.5
      const tunnelCenterLz = (c.depthFront - c.poolCenterBack) * 0.5
      const fullHalfLen = (c.depthFront + c.depthBack) * 0.5
      const fullCenterLz = (c.depthFront - c.depthBack) * 0.5
      const sideHx = c.wallThick * 0.5
      const sideLx = Math.max(c.halfWidth, c.chamberRadius) + sideHx - 0.15
      const bedMin = Math.min(-2.5, this.sampler.heightAt(c.x, c.z) - c.y - 2.0)
      const wallTop = Math.max(c.archHeight, c.chamberHeight) + 0.5
      const wallHy = (wallTop - bedMin) * 0.5
      const wallLy = (wallTop + bedMin) * 0.5

      const roofHy = Math.max(1.0, c.roofThick * 0.5)
      const roofLy = c.archHeight - 0.35 + roofHy
      const chamberRoofLy = c.chamberHeight - 0.35 + roofHy

      // Leave the full drive-in tunnel AND secret interior chamber open to `-c.depthBack` (#519).
      const specs = [
        { lx: -sideLx, ly: wallLy, lz: fullCenterLz, hx: sideHx, hy: wallHy, hz: fullHalfLen },
        { lx: sideLx, ly: wallLy, lz: fullCenterLz, hx: sideHx, hy: wallHy, hz: fullHalfLen },
        { lx: 0, ly: roofLy, lz: tunnelCenterLz, hx: c.halfWidth + sideHx, hy: roofHy, hz: tunnelHalfLen },
        { lx: 0, ly: chamberRoofLy, lz: -c.poolCenterBack, hx: c.chamberRadius + sideHx, hy: roofHy, hz: c.chamberRadius + sideHx * 0.5 },
        { lx: 0, ly: wallLy, lz: -(c.depthBack + 1.2), hx: c.chamberRadius + sideHx, hy: wallHy, hz: 1.4 },
      ]

      const colliders: PlacedCollider[] = []
      for (const spec of specs) {
        const ox = spec.lx * cosY + spec.lz * sinY
        const oz = -spec.lx * sinY + spec.lz * cosY
        const desc = RAPIER.ColliderDesc.cuboid(spec.hx, spec.hy, spec.hz)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          .setFriction(0.8)
          .setRotation({ x: 0, y: qHalf, z: 0, w: qW })
          .setTranslation(c.x + ox, c.y + spec.ly, c.z + oz)
        const collider = this.world.createCollider(desc)
        collider.setEnabled(this.enabled)
        colliders.push({ collider, ox, oy: spec.ly, oz })
      }

      const shD = 1040 + c.clearRadius
      this.entries.push({
        placement: c,
        mesh,
        fountain: this.addFountain(c),
        colliders,
        colTileX: c.x,
        colTileZ: c.z,
        baseY: c.y,
        topAngle: 0,
        topAngleInvR: -1,
        horizBase: 0,
        shDSq: shD * shD,
      })
    }
    markStaticCurveTree(this.group)
    this.syncX = this.syncZ = Infinity
    this.lastPlaceCamX = NaN
    this.place()
  }

  /** The most a welded hood's edge stands above the ground it joins, metres (negative: under it); 0 when none is welded. */
  joinGap = 0

  private addWelded(c: SpringCavePlacement): void {
    const hood = buildSpringHood(this.sampler.data, this.sampler, c)
    this.joinGap = this.entries.length ? Math.max(this.joinGap, hood.joinGap) : hood.joinGap
    const mesh = new THREE.Mesh(caveRockGeometry('spring-cave-welded', hood), this.caveRock!.material)
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = 'spring-cave'
    mesh.position.set(c.x, 0, c.z)
    freezeMatrix(mesh)
    this.group.add(mesh)
    // Vertices are world heights, so the collider and the mesh sit at height 0 (oy cancels c.y).
    const desc = RAPIER.ColliderDesc.trimesh(hood.positions, hood.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.8)
      .setTranslation(c.x, 0, c.z)
    const collider = this.world.createCollider(desc)
    collider.setEnabled(this.enabled)
    const shD = 1040 + c.clearRadius
    this.entries.push({ placement: c, mesh, fountain: this.addFountain(c), colliders: [{ collider, ox: 0, oy: -c.y, oz: 0 }], colTileX: c.x, colTileZ: c.z, baseY: 0, topAngle: 0, topAngleInvR: -1, horizBase: 0, shDSq: shD * shD })
  }

  private syncEnabled(): boolean {
    const enabled = Boolean(worldSpringCaves.value)
    if (enabled === this.enabled) return enabled
    this.enabled = enabled
    this.group.visible = enabled
    for (const entry of this.entries) {
      for (const c of entry.colliders) {
        if (c.collider.isValid()) c.collider.setEnabled(enabled)
      }
    }
    return enabled
  }

  private syncX = Infinity
  private syncZ = Infinity
  private readonly colPos = { x: 0, y: 0, z: 0 }

  /** Shift Rapier colliders to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    this.syncEnabled()
    if (!this.entries.length) return
    if (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6) return
    this.syncX = px
    this.syncZ = pz
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    for (const entry of this.entries) {
      const m = entry.placement
      const dmx = m.x - px, dmz = m.z - pz
      const wx = dmx > halfSize || dmx < -halfSize ? m.x - size * Math.round(dmx * invSize) : m.x
      const wz = dmz > halfSize || dmz < -halfSize ? m.z - size * Math.round(dmz * invSize) : m.z
      if (wx === entry.colTileX && wz === entry.colTileZ) continue
      entry.colTileX = wx
      entry.colTileZ = wz
      for (const c of entry.colliders) {
        if (c.collider.isValid()) { pos.x = wx + c.ox; pos.y = m.y + c.oy; pos.z = wz + c.oz; c.collider.setTranslation(pos) }
      }
    }
  }

  private place(): void {
    if (!this.entries.length || !this.camera) return
    const cam = this.camera.position
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.lastPlaceCamX && cam.z === this.lastPlaceCamZ
      && hs.x === this.lastPlaceHx && hs.z === this.lastPlaceHz
      && hsInvR === this.lastPlaceInvR && hs.eyeAngleMargin === this.lastPlaceEyeMargin
      && this.drawDistance === this.lastPlaceDraw && this.enabled === this.lastPlaceEnabled
    ) return
    this.lastPlaceCamX = cam.x; this.lastPlaceCamZ = cam.z
    this.lastPlaceHx = hs.x; this.lastPlaceHz = hs.z
    this.lastPlaceInvR = hsInvR; this.lastPlaceEyeMargin = hs.eyeAngleMargin
    this.lastPlaceDraw = this.drawDistance; this.lastPlaceEnabled = this.enabled
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance
    const enabled = this.enabled
    const entries = this.entries
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const c = entry.placement
      const dcx = c.x - camX, dcz = c.z - camZ
      const wx = dcx > halfSize || dcx < -halfSize ? c.x - size * Math.round(dcx * invSize) : c.x
      const wz = dcz > halfSize || dcz < -halfSize ? c.z - size * Math.round(dcz * invSize) : c.z
      if (entry.mesh.position.x !== wx || entry.mesh.position.z !== wz || entry.mesh.position.y !== entry.baseY) {
        entry.mesh.position.set(wx, entry.baseY, wz)
        entry.mesh.updateMatrix()
        if (entry.fountain) {
          entry.fountain.position.set(wx + c.poolX - c.x, c.surfaceY + 0.035, wz + c.poolZ - c.z)
          entry.fountain.updateMatrix()
        }
      }
      const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
      const maxD = drawDist + c.clearRadius
      let visible = enabled && distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = c.y + c.archHeight + c.roofThick + 12
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.topAngle = Math.acos(hsR / (hsR + top + 2))
            entry.horizBase = entry.topAngle * hsR + c.clearRadius + 6
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + c.clearRadius + 6
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      entry.mesh.visible = visible
      if (entry.fountain) entry.fountain.visible = visible && distSq < 120 * 120
      // A welded hood always casts: switching it on at a distance built its shadow pipeline in play.
      entry.mesh.castShadow = entry.baseY === 0 || distSq <= entry.shDSq
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const entry of this.entries) {
      yield entry.mesh
      if (entry.fountain) yield entry.fountain
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    if (!this.entries.length) return
    this.clock.value += dt
    this.lavaGlow.value = Math.max(0, Math.min(2, worldSpringCaveGlow.value))
    if (this.caveRock) { this.caveRock.clock.value = this.clock.value; this.caveRock.lavaGlow.value = this.lavaGlow.value }
    this.syncEnabled()
    this.place()
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.fountainGeometry?.dispose()
    this.fountainMaterial?.dispose()
    this.scene.remove(this.group)
  }
}
