/**
 * Renders procedural 3D rock hood/arch overlays over mountain spring caves (`data.caves`)
 * and maintains their wrapped primitive Rapier colliders.
 *
 * Uses one persistent `MeshStandardNodeMaterial` wired to `TerrainMaterial.groundColour(...)`
 * (when provided) modulated by interior ambient occlusion so exterior rock strata, hues, and
 * snow caps match the surrounding mountain seamlessly without rebuilding shaders on quality changes.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, normalGeometry, positionView, positionWorld, sin, uniform, vec2, vec3 } from 'three/tsl'
import { fastNoise3 as mx_noise_float } from '../../core/shaderF16'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { resolvedQualityProfile } from '../../core/quality'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import type { TerrainMaterial } from './material'
import { smoothstep } from './noise'
import { paletteFor } from './palettes'
import { sameValue, type GroundTiles } from './groundTiles'
import type { HeightSampler } from './sampler'
import { sampleGrid } from './surface'
import {
  caveReliefNoise,
  worldSpringCaveGlow,
  worldSpringCaves,
  type SpringCavePlacement,
} from './springCaveLayout'
import { buildSpringHood } from './caves/hoodVolume'
import { horizonSky, horizonToward } from '../sky/horizonSky'
import { type CaveRock, caveRockGeometry } from './caves/rockMaterial'
import { freezeMatrix } from '../staticMatrix'

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

interface CaveEntry {
  placement: SpringCavePlacement
  /** Built mesh, or null while deferred in `lazyWelded` mode (#151). */
  mesh: THREE.Mesh | null
  colliders: PlacedCollider[]
  colTileX: number
  colTileZ: number
  /** Height the mesh is placed at: the cave's floor for the shell, 0 for a welded hood (world heights). */
  baseY: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  shDSq: number
  /** Scratch RGB for `caveMouthSky` on cold water spring caves (#644, #660). */
  mouthSky?: [number, number, number]
}

/** How far beyond its clear radius a hood follows the slope it is grown from (m). */
const HOOD_GROUND = 24
/** Materialize deferred welded cave hood + trimesh when player or mover enters clearRadius + this distance (m). */
const PHYSICS_BUILD_MARGIN = 240
/** Max camera distance (beyond clearRadius) at which place() materializes a deferred welded cave hood (m). */
const VISUAL_BUILD_MAX_DIST = 360
/** Ticks between mover checks while the player is stationary and an unbuilt cave remains. */
const MOVER_POLL_TICKS = 15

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
      const glowVal = cave.hot ? glowMag : 0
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
    cave.hot ? 0.95 : 0,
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
  private readonly entries: CaveEntry[] = []
  private unbuiltCount = 0
  private weldedBuiltCount = 0
  private hasSynced = false
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(16)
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
  private pendingNearestIdx = -1
  private warmCaveMesh: THREE.Mesh | null = null
  private warmRevision = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly look?: TerrainMaterial,
    /** The world's cave rock, for hoods welded into their slope (`terrain.caves`). Not owned here. */
    private readonly caveRock?: CaveRock,
    /** Defer distant welded hoods + FIX_INTERNAL_EDGES trimesh colliders until approach (#151). */
    private readonly lazyWelded = false,
    /** Defer the spawn-nearest welded hood from synchronous boot into warmCpuDuringBatch() (#151). */
    private readonly deferNearest = false,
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
    if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
    // Cave walls keep the per-pixel air (#771).
    mat.userData.airVolume = false
    const ao = attribute<'float'>('caveAO', 'float')
    const volcanic = attribute<'float'>('volcanic', 'float')
    mat.colorNode = look
      ? look.groundColour(p, normalGeometry.y, volcanic).mul(ao).mul(grain)
      : attribute<'vec3'>('color', 'vec3').mul(ao).mul(grain)
    const caveGlowAttr = attribute<'float'>('caveGlow', 'float')
    mat.emissiveNode = Fn(() => {
      const out = vec3(0).toVar()
      const glow = caveGlowAttr.mul(this.lavaGlow).toVar()
      // Outer cave hoods and cold water springs have caveGlow == 0; positive glow is lava magma (#660).
      // Distance-fade with vCaveFade.x (1 within 150 m, 0 past 280 m) so distant caves never read as night-sky discs (#615).
      If(glow.greaterThan(0.001).and(vCaveFade.x.greaterThan(0.001)), () => {
        const pulse = sin(this.clock.mul(1.5).add(p.x.mul(0.22)).add(p.z.mul(0.19))).mul(0.12).add(0.94)
        out.assign(vec3(1.25, 0.28, 0.03).mul(glow).mul(pulse).mul(vCaveFade.x))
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

  /** Total spring cave sites tracked in the current world. */
  get siteCount(): number { return this.entries.length }
  /** Number of spring cave sites whose geometry and colliders are currently built. */
  get builtCount(): number { return this.entries.length - this.unbuiltCount }

  private clearWarmMesh(): void {
    if (!this.warmCaveMesh) return
    this.group.remove(this.warmCaveMesh)
    this.warmCaveMesh.geometry.dispose()
    retire(this.warmCaveMesh)
    this.warmCaveMesh = null
  }

  /**
   * 1-triangle placeholder using exact `caveRockGeometry` vertex attributes so covered
   * precompile compiles `cave-rock` while the spawn-nearest hood builds inside `warmCpuDuringBatch()` (#151).
   */
  private ensureWarmMesh(): THREE.Mesh | null {
    if (!this.caveRock) return null
    if (this.warmCaveMesh) return this.warmCaveMesh
    const geom = caveRockGeometry('spring-cave-warm', {
      positions: new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
      volcanic: new Float32Array([0, 0, 0]),
      skin: new Float32Array([0.5, 0.5, 0.5]),
      light: new Float32Array([1, 1, 1]),
      glow: new Float32Array([0, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
      fill: new Float32Array([0, 0, 0]),
      mouth: new Float32Array([0, 0, 0]),
    })
    const mesh = new THREE.Mesh(geom, this.caveRock.material)
    mesh.name = 'spring-cave-warm'
    mesh.castShadow = true
    mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
    mesh.visible = false
    freezeMatrix(mesh)
    this.group.add(mesh)
    this.warmCaveMesh = mesh
    return mesh
  }

  private clear(): void {
    this.warmRevision++
    this.pendingNearestIdx = -1
    this.clearWarmMesh()
    for (const entry of this.entries) this.removeEntry(entry)
    this.entries.length = 0
    this.unbuiltCount = 0
    this.weldedBuiltCount = 0
  }

  /**
   * Make the caves of the world as it now is. `changed`: the ground that moved since they were last
   * made, where only a stroke of a brush did (#542): a cave on other ground stays as it stands.
   */
  rebuild(changed: GroundTiles | null = null): void {
    if (changed && this.keepUnchanged(changed)) return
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
    this.hasSynced = false
    this.syncX = this.syncZ = Infinity
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    if (d.settings.caves && this.caveRock) {
      if (this.lazyWelded && (caves.length > 1 || this.deferNearest)) {
        // Keep only the single cave nearest spawn eager (or deferred into warmCpuDuringBatch when
        // deferNearest is enabled so boot CPU overlaps with Dawn's async pipeline compile, #151);
        // defer all remaining distant hoods + FIX_INTERNAL_EDGES trimeshes until approach.
        const spawn = d.layout.spawns?.[0]
        const refX = spawn ? spawn.x : 0
        const refZ = spawn ? spawn.z : 0
        const size = d.size, halfSize = size * 0.5, invSize = 1 / size
        let nearestIdx = 0
        let bestDistSq = Infinity
        for (let i = 0; i < caves.length; i++) {
          const c = caves[i]
          const dx = c.x - refX, dz = c.z - refZ
          const wx = dx > halfSize || dx < -halfSize ? dx - size * Math.round(dx * invSize) : dx
          const wz = dz > halfSize || dz < -halfSize ? dz - size * Math.round(dz * invSize) : dz
          const d2 = wx * wx + wz * wz
          if (d2 < bestDistSq) { bestDistSq = d2; nearestIdx = i }
        }
        for (let i = 0; i < caves.length; i++) {
          const entry = this.createDeferredWeldedEntry(caves[i])
          this.entries.push(entry)
          if (i === nearestIdx) {
            if (this.deferNearest) this.pendingNearestIdx = i
            else this.ensureCaveBuilt(entry, caves[i].x, caves[i].z, false)
          }
        }
      } else {
        for (const c of caves) {
          const entry = this.createDeferredWeldedEntry(c)
          this.entries.push(entry)
          this.ensureCaveBuilt(entry, c.x, c.z, false)
        }
      }
      markStaticCurveTree(this.group)
      this.lastPlaceCamX = NaN
      this.place()
      return
    }

    const receiveShadow = resolvedQualityProfile() !== 'mobile'
    for (const c of caves) {
      const geometry = buildCaveHoodGeometry(c, this.sampler, lookIdx, snowHeight)
      const mesh = new THREE.Mesh(geometry, this.material)
      mesh.castShadow = true
      mesh.receiveShadow = receiveShadow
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

  /** Keep every cave whose site and ground are what they were, and make the others again where they stand. False: make all of them. */
  private keepUnchanged(changed: GroundTiles): boolean {
    const caves = this.sampler.data.caves ?? []
    if (!caves.length || caves.length !== this.entries.length) return false
    const moved = caves.flatMap((c, i) =>
      sameValue(this.entries[i].placement, c, true) && !changed.touches(c.x, c.z, c.clearRadius + HOOD_GROUND) ? [] : [i])
    if (!moved.length) return true
    if (!this.sampler.data.settings.caves || !this.caveRock || !this.lazyWelded) return false
    for (const i of moved) {
      const old = this.entries[i], built = old.mesh !== null
      if (built) this.weldedBuiltCount--; else this.unbuiltCount--
      const next = this.entries[i] = this.createDeferredWeldedEntry(caves[i])
      // What stood goes only once its successor is there, so nothing blinks and nothing falls through.
      if (built) this.ensureCaveBuilt(next, old.colTileX, old.colTileZ)
      this.removeEntry(old)
    }
    this.syncX = this.syncZ = Infinity
    this.lastPlaceCamX = NaN
    this.place()
    return true
  }

  private removeEntry(entry: CaveEntry): void {
    if (entry.mesh) {
      this.group.remove(entry.mesh)
      entry.mesh.geometry.dispose()
      retire(entry.mesh)
    }
    for (const c of entry.colliders) if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
  }

  /** The most a welded hood's edge stands above the ground it joins, metres (negative: under it); 0 when none is welded. */
  joinGap = 0

  private createDeferredWeldedEntry(c: SpringCavePlacement): CaveEntry {
    const shD = 1040 + c.clearRadius
    this.unbuiltCount++
    return {
      placement: c,
      mesh: null,
      colliders: [],
      colTileX: c.x,
      colTileZ: c.z,
      baseY: 0,
      topAngle: 0,
      topAngleInvR: -1,
      horizBase: 0,
      shDSq: shD * shD,
    }
  }

  private ensureCaveBuilt(entry: CaveEntry, wx: number, wz: number, markCurve = true): void {
    if (entry.mesh !== null || !this.caveRock) return
    this.clearWarmMesh()
    if (this.pendingNearestIdx >= 0 && this.entries[this.pendingNearestIdx] === entry) {
      this.pendingNearestIdx = -1
    }
    const c = entry.placement
    const hood = buildSpringHood(this.sampler.data, this.sampler, c)
    this.joinGap = this.weldedBuiltCount > 0 ? Math.max(this.joinGap, hood.joinGap) : hood.joinGap
    this.weldedBuiltCount++
    const mesh = new THREE.Mesh(caveRockGeometry('spring-cave-welded', hood), this.caveRock.material)
    mesh.castShadow = true
    mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
    mesh.name = 'spring-cave'
    if (!c.hot) {
      mesh.userData.springWaterBounce = 1
      if (horizonSky.valid) {
        mesh.userData.caveMouthSky = horizonToward(c.dirX, c.dirZ, entry.mouthSky ??= [0, 0, 0])
      } else if (entry.mouthSky) {
        mesh.userData.caveMouthSky = entry.mouthSky
      }
    }
    mesh.position.set(wx, 0, wz)
    freezeMatrix(mesh)
    this.group.add(mesh)
    // Vertices are world heights, so the collider and the mesh sit at height 0 (oy cancels c.y).
    const desc = RAPIER.ColliderDesc.trimesh(hood.positions, hood.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.8)
      .setTranslation(wx, 0, wz)
    const collider = this.world.createCollider(desc)
    collider.setEnabled(this.enabled)
    entry.mesh = mesh
    entry.colliders.push({ collider, ox: 0, oy: -c.y, oz: 0 })
    entry.colTileX = wx
    entry.colTileZ = wz
    this.unbuiltCount--
    if (markCurve) {
      markStaticCurveTree(this.group)
      this.lastPlaceCamX = NaN
    }
  }

  /**
   * The sky each cold water spring cave's mouth looks at (#644, #660): horizon colour in its
   * outward downstream direction `(dirX, dirZ)`, written to `userData.caveMouthSky` for rockMaterial.ts.
   */
  setMouthSky(): void {
    if (!horizonSky.valid) return
    for (const entry of this.entries) {
      const c = entry.placement
      if (c.hot) continue
      const sky = horizonToward(c.dirX, c.dirZ, entry.mouthSky ??= [0, 0, 0])
      if (entry.mesh) entry.mesh.userData.caveMouthSky = sky
    }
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

  private flushPendingNearest(markCurve = true): void {
    const idx = this.pendingNearestIdx
    if (idx < 0 || idx >= this.entries.length) {
      this.pendingNearestIdx = -1
      return
    }
    this.pendingNearestIdx = -1
    const entry = this.entries[idx]
    if (entry.mesh === null) {
      this.ensureCaveBuilt(entry, entry.placement.x, entry.placement.z, markCurve)
    }
  }

  /** Build the deferred spawn-nearest welded spring cave while entry shaders compile (#151). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (this.pendingNearestIdx < 0) return
    const rev = this.warmRevision
    await yieldFrame('Building spring caves')
    if (rev !== this.warmRevision || this.pendingNearestIdx < 0) return
    this.flushPendingNearest(true)
    this.lastPlaceCamX = NaN
    this.place()
    if (Number.isFinite(this.syncX) && Number.isFinite(this.syncZ)) {
      const px = this.syncX, pz = this.syncZ
      this.syncX = this.syncZ = Infinity
      this.syncColliders(px, pz)
    }
  }

  /** Shift Rapier colliders to the tile image nearest the player (`keepSeam()`), materializing deferred caves for approaching players or movers. */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return
    this.syncEnabled()
    if (!this.entries.length) return
    if (this.pendingNearestIdx >= 0) this.flushPendingNearest(true)
    this.hasSynced = true
    const moved = !(Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (this.unbuiltCount === 0) return
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    let activeMovers = 0
    if (this.unbuiltCount > 0 && movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const body = movers[i]
        if (!body.isValid()) continue
        const t = body.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }
    const coords = this.moverCoords
    const pos = this.colPos
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const m = entry.placement
      const dmx = m.x - px, dmz = m.z - pz
      const wx = dmx > halfSize || dmx < -halfSize ? m.x - size * Math.round(dmx * invSize) : m.x
      const wz = dmz > halfSize || dmz < -halfSize ? m.z - size * Math.round(dmz * invSize) : m.z
      if (entry.mesh === null) {
        const actR = m.clearRadius + PHYSICS_BUILD_MARGIN
        const actSq = actR * actR
        const pdx = wx - px, pdz = wz - pz
        if (pdx * pdx + pdz * pdz <= actSq) {
          this.ensureCaveBuilt(entry, wx, wz)
          continue
        }
        if (activeMovers > 0) {
          let triggered = false
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2], mz = coords[j * 2 + 1]
            const dmmx = m.x - mx, dmmz = m.z - mz
            const mwx = dmmx > halfSize || dmmx < -halfSize ? m.x - size * Math.round(dmmx * invSize) : m.x
            const mwz = dmmz > halfSize || dmmz < -halfSize ? m.z - size * Math.round(dmmz * invSize) : m.z
            const mdx = mwx - mx, mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= actSq) {
              this.ensureCaveBuilt(entry, mwx, mwz)
              triggered = true
              break
            }
          }
          if (triggered) continue
        }
        entry.colTileX = wx
        entry.colTileZ = wz
        continue
      }
      if (!moved || (wx === entry.colTileX && wz === entry.colTileZ)) continue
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
    let builtThisFrame = false
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const c = entry.placement
      const dcx = c.x - camX, dcz = c.z - camZ
      const wx = dcx > halfSize || dcx < -halfSize ? c.x - size * Math.round(dcx * invSize) : c.x
      const wz = dcz > halfSize || dcz < -halfSize ? c.z - size * Math.round(dcz * invSize) : c.z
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
      if (entry.mesh === null) {
        if (visible && this.hasSynced) {
          const buildD = Math.min(drawDist, VISUAL_BUILD_MAX_DIST) + c.clearRadius
          if (distSq <= buildD * buildD) {
            if (!builtThisFrame) {
              this.ensureCaveBuilt(entry, wx, wz)
              builtThisFrame = true
            } else {
              // Amortize deferred visual builds to at most 1 per frame; re-check next frame.
              this.lastPlaceCamX = NaN
              continue
            }
          } else {
            continue
          }
        } else {
          continue
        }
      }
      const mesh = entry.mesh!
      if (mesh.position.x !== wx || mesh.position.z !== wz || mesh.position.y !== entry.baseY) {
        mesh.position.set(wx, entry.baseY, wz)
        mesh.updateMatrix()
      }
      mesh.visible = visible
      // A welded hood always casts: switching it on at a distance built its shadow pipeline in play.
      mesh.castShadow = entry.baseY === 0 || distSq <= entry.shDSq
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    let yielded = false
    for (const entry of this.entries) {
      if (entry.mesh) {
        yielded = true
        yield entry.mesh
      }
    }
    if (!yielded && this.entries.length > 0 && this.sampler.data.settings.caves && this.caveRock) {
      const warm = this.ensureWarmMesh()
      if (warm) yield warm
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    if (!this.entries.length) return
    if (this.pendingNearestIdx >= 0) this.flushPendingNearest(true)
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.clock.value += safeDt
    this.lavaGlow.value = Math.max(0, Math.min(2, worldSpringCaveGlow.value))
    if (this.caveRock) { this.caveRock.clock.value = this.clock.value; this.caveRock.lavaGlow.value = this.lavaGlow.value }
    this.syncEnabled()
    this.place()
  }

  dispose(): void {
    this.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
