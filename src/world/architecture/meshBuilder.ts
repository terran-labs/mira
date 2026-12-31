/**
 * Composable procedural mesh & Rapier collider builder for `src/world/architecture/` (#542).
 *
 * Turns any `SpaceBasePlan` into:
 *  - indexed triangle buffers grouped by `ArchMaterialRole` (including true Buckminster Fuller
 *    icosahedral geodesic domes, sleek futuristic guard railings, plinth skirts, and lush
 *    procedural biosphere interior gardens with ferns, succulents, and glowing blossoms),
 *  - a single merged opaque `BufferGeometry` (`buildMergedSolidBuffer`) with vertex colours and
 *    a packed `aPaint` (SPACE_BASE_PARTS) so each grand station draws all solid architecture
 *    and biosphere flora in 1 opaque draw call,
 *  - `biosphereDomes` anchors for swirling interior atmosphere mist and animated fluttering butterflies,
 *  - Rapier static trimesh collider descriptors covering every drivable surface, safety curb,
 *    and sealed biosphere dome exterior.
 */
import * as THREE from 'three/webgpu'
import { emitSail } from './sail'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, bankedSurfaces, groups, loopSurfaces } from '../../core/physics'
import { drain, type SliceStep } from '../../core/sliced'
import { RouteGuards } from './routeJoins'
import { filletGuardChain, guardChains, type GuardChain, type GuardGusset } from './guardChains'
import { columnEvery, ribbonEdges, ribbonNormals, type RoadObstacle } from './roadRibbon'
import { deckSideCount, resolveRoads, roadObstacles, roomRoofFlank, type ResolvedRoad } from './roadLanding'
import { fuseDecks, type FusedDeck } from './deckFuse'
import { avenueNormalSampler, terrainAvenueSurface } from './avenueSurface'
import { SupportClearance } from './supportClearance'
import { emitShard } from './shardMesh'
import { VOLCANIC_GLASS_BODY, VOLCANIC_GLASS_SURFACE } from './volcanicGlass'
import {
  RAMP_APPROACH,
  LEVIATHAN_MIN_CEILING,
  LEVIATHAN_ENVELOPE,
  type ArchMaterialRole,
  type ArchPrimitive,
  type AvenueSpec,
  type AvenueTerrainGrid,
  type BiosphereSpec,
  type DeckSpec,
  type DomeSpec,
  type GirihRosetteSpec,
  type MinaretSpireSpec,
  type OasisPoolSpec,
  type OgeeArchSpec,
  type OnionDomeSpec,
  type OverpassSpec,
  type PlinthSkirtSpec,
  type RailGap,
  type RampSpec,
  type RoomSpec,
  type SkybridgeSpec,
  type SpaceBasePlan,
  type SpireSpec,
  type SweepingArchSpec,
  archRng,
  range,
} from './grammar'

export interface RoleMeshData {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
  readonly avenueRanges?: ReadonlyArray<{ start: number; end: number }>
  /** Vertices of volcanic glass (volcanicGlass.ts), start to end. */
  readonly glassRanges?: ReadonlyArray<{ start: number; end: number }>
}

export { anchorRampPointsToTerrain } from './rampGrounding'

interface TriangleMeshData {
  readonly vertices: Float32Array
  readonly indices: Uint32Array
}

/** The top line of one welded guard rail in base-local space: x, y, z per point (#880, read-only). */
export interface GuardRail {
  readonly points: Float32Array
  readonly closed: boolean
}

export interface ColliderMeshData extends TriangleMeshData {
  /** A continuous driving surface through vertical, kept out of the wall split. */
  readonly loop?: TriangleMeshData
  /** Leading indices explicitly swept as road, including banks steeper than 45 degrees. */
  readonly roadEnd?: number
  /** True when the base carries banked curved roadways (#1696, Ride camera bank follow). */
  readonly banked?: boolean
  readonly guards?: TriangleMeshData
  /** Where each guard's top runs. Nothing is built from this; it only reports what was built. */
  readonly rails?: readonly GuardRail[]
  /**
   * Glass of a dome a vehicle can enter (#542): a thin shell pressed from inside or outside. It is its own
   * two-sided collider because the main one fixes internal edges, which makes it one-sided: a body
   * touching a face from behind is pushed out through its front, so a vehicle inside a dome that
   * drove into the outward-facing glass was thrown out through it.
   */
  readonly shell?: TriangleMeshData
  /** Runs of `indices`, as [start, end), that each close one convex piece: a column, a tower base, a stretch of arch. */
  readonly solids?: readonly (readonly [number, number])[]
}

export interface BiosphereDomeAnchor {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly seed: number
  readonly butterflies: number
  readonly mistColor: string
}

export type SpaceBaseLod = 0 | 1 | 2 | 3

export interface BuiltSpaceBase {
  readonly plan: SpaceBasePlan
  readonly lod: SpaceBaseLod
  readonly meshes: Readonly<Record<ArchMaterialRole, RoleMeshData>>
  /** Drivable surfaces and structures, with guard contact triangles in their own query group. */
  readonly collider: ColliderMeshData
  /** Living Biosphere greenhouse dome centers/radii for swirling interior mist & fluttering butterflies. */
  readonly biosphereDomes: readonly BiosphereDomeAnchor[]
  readonly triangleCount: number
  readonly bounds: { readonly min: [number, number, number]; readonly max: [number, number, number] }
}

export const ALL_ARCH_ROLES: readonly ArchMaterialRole[] = [
  'shell', 'deck', 'glass', 'glow', 'trim', 'accent', 'foliage', 'soil', 'blossom',
]

export const OPAQUE_ARCH_ROLES: readonly ArchMaterialRole[] = [
  'shell', 'deck', 'trim', 'accent', 'glow', 'soil', 'foliage', 'blossom',
]

type V3 = [number, number, number]
const GUARD_HALF_THICKNESS = 0.26
type RailSection = { left: V3; right: V3 }

function footingBottomY(
  x: number,
  z: number,
  defaultFloor: number,
  localGroundY?: (lx: number, lz: number) => number,
): number {
  if (!localGroundY) return defaultFloor
  // Anchor the whole foot on a cross-slope, including the downhill edge.
  const radius = 1.85
  return Math.min(defaultFloor, localGroundY(x, z) - 4, localGroundY(x - radius, z) - 4,
    localGroundY(x + radius, z) - 4, localGroundY(x, z - radius) - 4, localGroundY(x, z + radius) - 4)
}

/**
 * The longest level run a triangle of a player's base is drawn with, m. The planet bends it only at its corners: with one
 * triangle from the middle to the edge of the largest plaza, the floor was drawn 0.36 m under the wheels halfway out (#1519).
 */
const DRAWN_SIDE = 15
/** Triangles the finishing and the merging of a shape take in one piece (#1511). */
export const FINISH_PIECE = 1000

class MeshCollector {
  private readonly pos: Record<ArchMaterialRole, number[]> = {
    shell: [], deck: [], glass: [], glow: [], trim: [], accent: [], foliage: [], soil: [], blossom: [],
  }
  private readonly idx: Record<ArchMaterialRole, number[]> = {
    shell: [], deck: [], glass: [], glow: [], trim: [], accent: [], foliage: [], soil: [], blossom: [],
  }
  private readonly normalOverrides: Partial<Record<ArchMaterialRole, Map<number, V3>>> = {}
  private readonly avenueRanges: Partial<Record<ArchMaterialRole, Array<{ start: number; end: number }>>> = {}
  private readonly glassRanges: Array<{ start: number; end: number }> = []
  private readonly colPos: number[] = []
  private readonly colIdx: number[] = []
  private readonly solids: [number, number][] = []
  private readonly guardPos: number[] = []
  private readonly guardIdx: number[] = []
  private readonly rails: GuardRail[] = []
  private readonly shellPos: number[] = []
  private readonly shellIdx: number[] = []
  /** While set, colliding triangles go to the two-sided shell collider (dome glass, #542). */
  twoSided = false
  private readonly guardVertex = new Map<string, number>()
  readonly guards = new RouteGuards()
  /** The openings the piece being built marks in its own rails (`railGaps`). */
  railGaps?: readonly RailGap[]
  routeSurface = false
  readonly biosphereDomes: BiosphereDomeAnchor[] = []
  readonly clearance = new SupportClearance()
  readonly supports: Array<{ owner: number; emit: () => void }> = []
  collectFaces = true
  /** Draw everything in pieces that run no farther than DRAWN_SIDE. What is solid stays as it is. */
  drawnRound = false
  roadDepth = 0
  elevatedFloor = false
  /** True once any emitted road ribbon carries inward banking (#1696). */
  hasBankedRoad = false
  /** Smooth concave guardrail junction corners into tangent-continuous curves with flush deck gussets. */
  filletGuards = true
  /** Solid obstacle footprints used to keep guard fillets clear of domes, spires, rooms, and shards. */
  guardObstacles: readonly RoadObstacle[] = []
  /** While set, everything is turned about this upright line: for the shapes that know no turn of their own. */
  turnedAbout?: { readonly x: number; readonly z: number; readonly cos: number; readonly sin: number }

  deferSupport(emit: () => void): void {
    this.supports.push({ owner: this.clearance.owner, emit })
  }

  private supportChoice: number | undefined
  private supportAttempt = 0

  acceptSupport(x: number, z: number, radius: number, bottom: number, top: number, standing = false): boolean {
    const attempt = this.supportAttempt++
    if (this.supportChoice !== undefined) return attempt === this.supportChoice
    if (!this.clearance.reserve(x, z, radius, bottom, top, standing)) return false
    this.supportChoice = attempt
    return true
  }

  *emitSupports(choices?: readonly number[]): Generator<SliceStep, number[]> {
    this.collectFaces = false
    const made: number[] = []
    for (const [index, { owner, emit }] of this.supports.entries()) {
      if (index % 16 === 15) yield
      this.clearance.owner = owner
      this.supportAttempt = 0
      this.supportChoice = choices?.[index]
      emit()
      made.push(this.supportChoice ?? -1)
    }
    return made
  }

  constructor(readonly buildCollider = true, readonly clearanceOnly = false) {}

  private loop?: TriangleMeshData
  private roadEnd = 0
  addRoad(mesh: TriangleMeshData, inverted = false): void {
    if (!this.buildCollider) return
    if (inverted) {
      this.loop = mesh
      return
    }
    if (this.colIdx.length) throw Error('Emit the road before its supports')
    for (const p of mesh.vertices) this.colPos.push(p)
    for (const i of mesh.indices) this.colIdx.push(i)
    this.roadEnd = mesh.indices.length
  }

  addGuard(
    from: V3, to: V3, height: number, curb: number, glow: boolean, outwardX: number, outwardZ: number,
    section?: readonly [number, number, number],
  ): void {
    if (this.clearanceOnly) return
    const magnitude = Math.hypot(outwardX, outwardZ)
    if (magnitude < 1e-6) return
    this.guards.edges.push({ from, to, owner: this.clearance.owner, height: Math.max(1.8, height), curb, glow, section,
      outward: [outwardX / magnitude, outwardZ / magnitude], openings: this.railGaps })
  }

  addGuardApproach(section: number, triangles: readonly (readonly V3[])[]): void {
    if (this.clearanceOnly) return
    for (const [a, b, c] of triangles) this.guards.addSurface(this.clearance.owner, a, b, c, section)
  }

  private emitGuardGusset(gusset: GuardGusset, lod: SpaceBaseLod): void {
    const up: V3 = [0, 1, 0]
    const down: V3 = [0, -1, 0]
    const { triangles, outerEdge, outerNormals, thickness, glow } = gusset
    for (const [a, b, c] of triangles) {
      this.addTri('deck', a, b, c, true, [up, up, up])
      const aB: V3 = [a[0], a[1] - thickness, a[2]]
      const bB: V3 = [b[0], b[1] - thickness, b[2]]
      const cB: V3 = [c[0], c[1] - thickness, c[2]]
      this.addTri('shell', aB, cB, bB, false, [down, down, down])
    }
    const inset = 0.28
    for (let i = 0; i < outerEdge.length - 1; i++) {
      const f0 = outerEdge[i], f1 = outerEdge[i + 1]
      const [ox, oz] = outerNormals[i]
      const b0: V3 = [f0[0] - ox * inset, f0[1] - thickness, f0[2] - oz * inset]
      const b1: V3 = [f1[0] - ox * inset, f1[1] - thickness, f1[2] - oz * inset]
      // Orient outward fascia quad so face normal aligns with drop-side outward normal (ox, oz).
      const rightSide = (f1[0] - f0[0]) * oz - (f1[2] - f0[2]) * ox >= 0
      if (rightSide) this.addQuad('shell', f0, b0, b1, f1, true)
      else this.addQuad('shell', b0, f0, f1, b1, true)

      if (glow && lod <= 2) {
        // Carry the luminous deck rim seamlessly around the organic fillet curve.
        const yHi = -thickness * 0.16, yLo = -thickness * 0.34, out = 0.05
        const gT0: V3 = [f0[0] + ox * out, f0[1] + yHi, f0[2] + oz * out]
        const gT1: V3 = [f1[0] + ox * out, f1[1] + yHi, f1[2] + oz * out]
        const gB0: V3 = [f0[0] + ox * out, f0[1] + yLo, f0[2] + oz * out]
        const gB1: V3 = [f1[0] + ox * out, f1[1] + yLo, f1[2] + oz * out]
        if (rightSide) this.addQuad('glow', gT0, gB0, gB1, gT1, false)
        else this.addQuad('glow', gB0, gT0, gT1, gB1, false)
      }
    }
  }

  *emitGuards(lod: SpaceBaseLod): Generator<SliceStep, void> {
    const edges = this.guards.exposedEdges()
    yield
    const filletSegments = lod <= 1 ? 8 : lod === 2 ? 5 : 3
    for (const rawChain of guardChains(edges)) {
      if (this.filletGuards) {
        const { chain, gussets } = filletGuardChain(rawChain, {
          segments: filletSegments,
          obstacles: this.guardObstacles,
          coversRoad: (x, y, z) => this.guards.coversPoint(x, y, z),
          thickness: 1.05,
        })
        for (const gusset of gussets) this.emitGuardGusset(gusset, lod)
        this.emitGuardChain(chain, lod)
      } else {
        this.emitGuardChain(rawChain, lod)
      }
      yield
    }
  }

  private addGuardTri(a: V3, b: V3, c: V3): void {
    if (!this.buildCollider) return
    const indices = [a, b, c].map(p => {
      const key = p.join(',')
      const existing = this.guardVertex.get(key)
      if (existing !== undefined) return existing
      const index = this.guardPos.length / 3
      this.guardPos.push(...p)
      this.guardVertex.set(key, index)
      return index
    })
    if (new Set(indices).size === 3) this.guardIdx.push(...indices)
  }

  /** Derive the crash beam, handrail and welded contact slab from common mitered sections. */
  private emitGuardChain({ points: chain, edges }: GuardChain, lod: SpaceBaseLod): void {
    const halfThick = GUARD_HALF_THICKNESS
    const closed = chain[0] === chain[chain.length - 1]
    const points = closed ? chain.slice(0, -1) : chain
    const height = Math.max(...edges.map(edge => edge.height))
    if (this.buildCollider && points.length > 1) {
      const top = new Float32Array(points.length * 3)
      for (let i = 0; i < points.length; i++) {
        const p = points[i]
        top[i * 3] = p[0]
        top[i * 3 + 1] = p[1] + height
        top[i * 3 + 2] = p[2]
      }
      this.rails.push({ points: top, closed })
    }
    const segments = Array.from(edges, (_, i) => {
      const a = points[i], b = points[(i + 1) % points.length]
      const dx = b[0] - a[0], dz = b[2] - a[2]
      const length = Math.hypot(dx, dz)
      return length < 1e-4 ? undefined : { x: -dz / length, z: dx / length, length }
    })
    const section = (p: V3, x: number, z: number): RailSection => ({
      left: [p[0] - x, p[1], p[2] - z],
      right: [p[0] + x, p[1], p[2] + z],
    })
    const above = (p: V3, dy: number): V3 => [p[0], p[1] + dy, p[2]]
    const handrailHeight = 0.11
    const beamHeight = 0.56
    const mix = (a: V3, b: V3, t: number): V3 => [
      a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
    ]
    const inset = (s: RailSection, fraction: number): RailSection => ({
      left: mix(s.left, s.right, fraction), right: mix(s.right, s.left, fraction),
    })
    const bands = (s: RailSection) => ({
      beam: s,
      handrail: inset(s, 0.34),
    })
    const contactQuad = (a: V3, b: V3, c: V3, d: V3): void => {
      this.addGuardTri(a, b, c)
      this.addGuardTri(a, c, d)
    }
    const skin = (a: V3, b: V3): void => {
      if (a !== b) contactQuad(a, above(a, height), above(b, height), b)
    }
    const span = (
      a: RailSection, b: RailSection, low: number, high: number,
      sides: ArchMaterialRole, crown: ArchMaterialRole, marker = false,
    ): void => {
      const al = above(a.left, high), ar = above(a.right, high)
      const bl = above(b.left, high), br = above(b.right, high)
      this.addQuad(sides, above(a.left, low), al, bl, above(b.left, low))
      this.addQuad(sides, above(b.right, low), br, ar, above(a.right, low))
      if (marker) {
        const sa = inset({ left: al, right: ar }, 0.44)
        const sb = inset({ left: bl, right: br }, 0.44)
        this.addQuad(crown, al, sa.left, sb.left, bl)
        this.addQuad('glow', sa.left, sa.right, sb.right, sb.left)
        this.addQuad(crown, sa.right, ar, br, sb.right)
      } else this.addQuad(crown, al, ar, br, bl)
      this.addQuad(sides, above(a.right, low), above(a.left, low), above(b.left, low), above(b.right, low))
    }
    const visibleEnd = (
      s: RailSection, low: number, high: number, start: boolean, role: ArchMaterialRole,
    ): void => {
      const a = start ? s.right : s.left
      const b = start ? s.left : s.right
      this.addQuad(role, above(a, low), above(a, high), above(b, high), above(b, low))
    }
    const emit = (a: RailSection, b: RailSection, edge: GuardChain['edges'][number]): void => {
      skin(a.left, b.left)
      skin(b.right, a.right)
      const aLeftTop = above(a.left, height), aRightTop = above(a.right, height)
      const bLeftTop = above(b.left, height), bRightTop = above(b.right, height)
      if (a.left === b.left) this.addGuardTri(aLeftTop, aRightTop, bRightTop)
      else if (a.right === b.right) this.addGuardTri(aLeftTop, aRightTop, bLeftTop)
      else contactQuad(aLeftTop, aRightTop, bRightTop, bLeftTop)

      const visualA = bands(a), visualB = bands(b)
      if (lod === 0) {
        // Machined 45-degree sci-fi top chamfer on the crash beam so sweeping curves catch directional highlights (#1696, #751).
        const bevelH = 0.08
        const shoulder = beamHeight - bevelH
        const capA = inset(visualA.beam, 0.14), capB = inset(visualB.beam, 0.14)
        this.addQuad('trim', above(visualA.beam.left, 0), above(visualA.beam.left, shoulder), above(visualB.beam.left, shoulder), above(visualB.beam.left, 0))
        this.addQuad('trim', above(visualB.beam.right, 0), above(visualB.beam.right, shoulder), above(visualA.beam.right, shoulder), above(visualA.beam.right, 0))
        this.addQuad('trim', above(visualA.beam.left, shoulder), above(capA.left, beamHeight), above(capB.left, beamHeight), above(visualB.beam.left, shoulder))
        this.addQuad('trim', above(visualB.beam.right, shoulder), above(capB.right, beamHeight), above(capA.right, beamHeight), above(visualA.beam.right, shoulder))
        this.addQuad('trim', above(capA.left, beamHeight), above(capA.right, beamHeight), above(capB.right, beamHeight), above(capB.left, beamHeight))
        this.addQuad('trim', above(visualA.beam.right, 0), above(visualA.beam.left, 0), above(visualB.beam.left, 0), above(visualB.beam.right, 0))
      } else {
        span(visualA.beam, visualB.beam, 0, beamHeight, 'trim', 'trim')
      }
      span(visualA.handrail, visualB.handrail, height - handrailHeight, height, 'trim', 'shell', edge.glow && lod === 0)
    }
    const cap = (s: RailSection, start: boolean): void => {
      const a = start ? s.right : s.left
      const b = start ? s.left : s.right
      contactQuad(a, above(a, height), above(b, height), b)
      const { beam, handrail } = bands(s)
      visibleEnd(beam, 0, beamHeight, start, 'trim')
      visibleEnd(handrail, height - handrailHeight, height, start, 'trim')
    }
    // Recess the posts within the crash beam's plan footprint and space them by metres.
    // A tighter tessellation through a curve need not add a forest of stanchions.
    const post = (a: RailSection, b: RailSection, start: number, end: number): void => {
      const at = (t: number) => inset({ left: mix(a.left, b.left, t), right: mix(a.right, b.right, t) }, 0.36)
      const from = at(start), to = at(end)
      const low = beamHeight - 0.01, high = height - handrailHeight + 0.01
      // The post top and bottom sit inside the solid rails.
      this.addQuad('trim', above(from.left, low), above(from.left, high), above(to.left, high), above(to.left, low))
      this.addQuad('trim', above(to.right, low), above(to.right, high), above(from.right, high), above(from.right, low))
      visibleEnd(from, low, high, true, 'trim')
      visibleEnd(to, low, high, false, 'trim')
    }
    const startSections: Array<RailSection | undefined> = []
    const endSections: Array<RailSection | undefined> = []
    for (let i = 0; i < points.length; i++) {
      const prevIndex = i === 0 && closed ? segments.length - 1 : i - 1
      const prev = segments[prevIndex], next = segments[i]
      const p = points[i]
      if (!prev && !next) continue

      if (prev && next) {
        const dot = prev.x * next.x + prev.z * next.z
        const turn = prev.x * next.z - prev.z * next.x
        // Bound both the width of the miter and its reach into short neighboring segments.
        const denom = 1 + dot
        if (denom >= 0.5 && halfThick * Math.abs(turn) <= 0.5 * Math.min(prev.length, next.length) * denom) {
          const scale = halfThick / denom
          const join = section(p, (prev.x + next.x) * scale, (prev.z + next.z) * scale)
          endSections[prevIndex] = startSections[i] = join
          continue
        }
        const a = section(p, prev.x * halfThick, prev.z * halfThick)
        const b = section(p, next.x * halfThick, next.z * halfThick)
        endSections[prevIndex] = a
        startSections[i] = b
        if (dot < 0 && Math.abs(turn) < 1e-6) {
          // An exact reversal is a physical rail extremity, with one face across the fold.
          cap(a, false)
        } else {
          // Bevel the outside of a sharp turn. The shared inside point keeps both walls joined.
          if (turn >= 0) a.right = b.right = p
          else a.left = b.left = p
          emit(a, b, edges[i])
        }
      } else if (prev) {
        const end = section(p, prev.x * halfThick, prev.z * halfThick)
        endSections[prevIndex] = end
        cap(end, false)
      } else if (next) {
        const start = section(p, next.x * halfThick, next.z * halfThick)
        startSections[i] = start
        cap(start, true)
      }
    }
    const spacing = lod <= 1 ? 4.2 : 8.4
    const length = segments.reduce((sum, segment) => sum + (segment?.length ?? 0), 0)
    const endInset = 0.1
    const count = closed ? Math.max(1, Math.ceil(length / spacing))
      : length < 1.2 ? 1 : Math.ceil((length - 2 * endInset) / spacing) + 1
    const pitch = closed ? length / count : count === 1 ? 0 : (length - 2 * endInset) / (count - 1)
    let nextPost = closed ? pitch * 0.5 : count === 1 ? length * 0.5 : endInset
    let distance = 0
    let postIndex = 0
    for (let i = 0; i < segments.length; i++) {
      const a = startSections[i], b = endSections[i], segment = segments[i]
      if (!a || !b || !segment) continue
      emit(a, b, edges[i])

      const end = distance + segment.length
      while (postIndex < count && nextPost <= end + 1e-6) {
        // A schedule over the whole chain gives a junction one post position.
        // Move the post wholly onto the owning span so its corners stay recessed.
        const width = Math.min(0.16 / segment.length, 0.9)
        const middle = (nextPost - distance) / segment.length
        const from = Math.max(0, Math.min(middle - width * 0.5, 1 - width))
        if (segment.length >= 0.08) post(a, b, from, from + width)
        postIndex++
        nextPost += pitch
      }
      distance = end
    }
  }

  addTri(
    role: ArchMaterialRole, a: V3, b: V3, c: V3, collide = false,
    normals?: readonly [V3, V3, V3], avenuePavement = false,
  ): void {
    // A quad with a held (shared) corner is one triangle; skip the empty one.
    if (a === b || b === c || a === c) return
    const about = this.turnedAbout
    if (about) {
      const { x, z, cos, sin } = about
      const turn = (p: V3, ox: number, oz: number): V3 => [ox + (p[0] - ox) * cos + (p[2] - oz) * sin, p[1], oz - (p[0] - ox) * sin + (p[2] - oz) * cos]
      a = turn(a, x, z); b = turn(b, x, z); c = turn(c, x, z)
      if (normals) normals = [turn(normals[0], 0, 0), turn(normals[1], 0, 0), turn(normals[2], 0, 0)]
    }
    if (this.routeSurface && collide && (role === 'deck' || role === 'glass') && !this.clearanceOnly
      && (b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2])) {
      this.guards.addSurface(this.clearance.owner, a, b, c)
    }
    if (this.collectFaces && (collide || role === 'glass')) {
      const upward = (b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2])
      const road = upward && (role === 'deck' || this.elevatedFloor) && collide
      this.clearance.addFace(a, b, c, road ? this.roadDepth : 0, road)
    }
    if (this.clearanceOnly) return
    const base = this.pos[role].length / 3
    this.draw(role, a, b, c, normals)
    if (avenuePavement) {
      const ranges = this.avenueRanges[role] ??= [], end = this.pos[role].length / 3
      const last = ranges.at(-1)
      if (last?.end === base) last.end = end
      else ranges.push({ start: base, end })
    }
    if (collide && this.buildCollider) {
      const pos = this.twoSided ? this.shellPos : this.colPos, idx = this.twoSided ? this.shellIdx : this.colIdx
      const cb = pos.length / 3
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
      idx.push(cb, cb + 1, cb + 2)
    }
  }

  /**
   * One triangle, or while `drawnRound` is set its halves: cut at the side that runs farthest until none runs too far. Two
   * triangles that share a side cut it at the same points, whatever their colour or tilt, so no gap opens between them.
   */
  private draw(role: ArchMaterialRole, a: V3, b: V3, c: V3, normals?: readonly [V3, V3, V3]): void {
    if (this.drawnRound) {
      const run = (p: V3, q: V3) => Math.hypot(q[0] - p[0], q[2] - p[2])
      const ab = run(a, b), bc = run(b, c), ca = run(c, a), most = Math.max(ab, bc, ca)
      if (most > DRAWN_SIDE) {
        const middle = (p: V3, q: V3): V3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]
        const [p, q, r] = most === ab ? [a, b, c] : most === bc ? [b, c, a] : [c, a, b]
        const m = middle(p, q)
        if (!normals) {
          this.draw(role, p, m, r)
          this.draw(role, m, q, r)
          return
        }
        const [na, nb, nc] = normals
        const [np, nq, nr] = most === ab ? [na, nb, nc] : most === bc ? [nb, nc, na] : [nc, na, nb]
        const n = middle(np, nq), l = Math.hypot(n[0], n[1], n[2]) || 1
        const nm: V3 = [n[0] / l, n[1] / l, n[2] / l]
        this.draw(role, p, m, r, [np, nm, nr])
        this.draw(role, m, q, r, [nm, nq, nr])
        return
      }
    }
    const pos = this.pos[role], base = pos.length / 3
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    this.idx[role].push(base, base + 1, base + 2)
    if (normals) {
      const overrides = this.normalOverrides[role] ??= new Map()
      for (let i = 0; i < normals.length; i++) overrides.set(base + i, normals[i])
    }
  }

  /** Mark what `emit` adds to the collider as one convex piece, so that nothing can get inside it. */
  solid(emit: () => void): void {
    const start = this.colIdx.length
    emit()
    if (this.colIdx.length > start) this.solids.push([start, this.colIdx.length])
  }

  /** Everything `build` adds to the trim is volcanic glass. */
  volcanicGlass(build: () => void): void {
    const start = this.pos.trim.length / 3
    build()
    const end = this.pos.trim.length / 3
    if (end > start) this.glassRanges.push({ start, end })
  }

  addQuad(role: ArchMaterialRole, a: V3, b: V3, c: V3, d: V3, collide = false): void {
    this.addTri(role, a, b, c, collide)
    this.addTri(role, a, c, d, collide)
  }

  addBeam(role: ArchMaterialRole, a: V3, b: V3, radius: number, collide = false): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-4) return
    const tx = dx / len, ty = dy / len, tz = dz / len
    // Pick stable perpendicular basis
    let ux = 0, uy = 1, uz = 0
    if (Math.abs(ty) > 0.92) { ux = 1; uy = 0; uz = 0 }
    let bx = ty * uz - tz * uy
    let by = tz * ux - tx * uz
    let bz = tx * uy - ty * ux
    const bl = Math.hypot(bx, by, bz) || 1
    bx = (bx / bl) * radius; by = (by / bl) * radius; bz = (bz / bl) * radius
    let nx = by * tz - bz * ty
    let ny = bz * tx - bx * tz
    let nz = bx * ty - by * tx
    const nl = Math.hypot(nx, ny, nz) || 1
    nx = (nx / nl) * radius; ny = (ny / nl) * radius; nz = (nz / nl) * radius

    const a0: V3 = [a[0] + bx, a[1] + by, a[2] + bz]
    const a1: V3 = [a[0] + nx, a[1] + ny, a[2] + nz]
    const a2: V3 = [a[0] - bx, a[1] - by, a[2] - bz]
    const a3: V3 = [a[0] - nx, a[1] - ny, a[2] - nz]
    const b0: V3 = [b[0] + bx, b[1] + by, b[2] + bz]
    const b1: V3 = [b[0] + nx, b[1] + ny, b[2] + nz]
    const b2: V3 = [b[0] - bx, b[1] - by, b[2] - bz]
    const b3: V3 = [b[0] - nx, b[1] - ny, b[2] - nz]
    this.addQuad(role, a0, a1, b1, b0, collide)
    this.addQuad(role, a1, a2, b2, b1, collide)
    this.addQuad(role, a2, a3, b3, b2, collide)
    this.addQuad(role, a3, a0, b0, b3, collide)
  }

  addBox(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number,
    yaw = 0,
    collide = false,
  ): void {
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
    const pt = (lx: number, ly: number, lz: number): V3 => [
      cx + lx * cosY + lz * sinY,
      cy + ly,
      cz - lx * sinY + lz * cosY,
    ]
    const p000 = pt(-hx, -hy, -hz), p100 = pt(hx, -hy, -hz), p110 = pt(hx, hy, -hz), p010 = pt(-hx, hy, -hz)
    const p001 = pt(-hx, -hy, hz), p101 = pt(hx, -hy, hz), p111 = pt(hx, hy, hz), p011 = pt(-hx, hy, hz)
    // Outward CCW winding on all 6 faces (+Y top, -Y bottom, +Z front, -Z back, +X right, -X left).
    const faces = (): void => {
      this.addQuad(role, p010, p011, p111, p110, collide)
      this.addQuad(role, p000, p100, p101, p001, collide)
      this.addQuad(role, p001, p101, p111, p011, collide)
      this.addQuad(role, p100, p000, p010, p110, collide)
      this.addQuad(role, p101, p100, p110, p111, collide)
      this.addQuad(role, p000, p001, p011, p010, collide)
    }
    // A 'deck' box is a floor and stays part of the road surface.
    if (role === 'deck') faces()
    else this.solid(faces)
  }

  addCylinder(
    role: ArchMaterialRole,
    x: number, y0: number, z: number,
    rBottom: number, rTop: number, height: number,
    sides: number,
    collide = false,
    leanX = 0, leanZ = 0,
  ): void {
    const y1 = y0 + height
    const topCenter: V3 = [x + leanX, y1, z + leanZ]
    const botCenter: V3 = [x, y0, z]
    this.solid(() => {
      for (let i = 0; i < sides; i++) {
        const a0 = (i / sides) * Math.PI * 2
        const a1 = ((i + 1) / sides) * Math.PI * 2
        const b0: V3 = [x + Math.cos(a0) * rBottom, y0, z + Math.sin(a0) * rBottom]
        const b1: V3 = [x + Math.cos(a1) * rBottom, y0, z + Math.sin(a1) * rBottom]
        const t0: V3 = [x + leanX + Math.cos(a0) * rTop, y1, z + leanZ + Math.sin(a0) * rTop]
        const t1: V3 = [x + leanX + Math.cos(a1) * rTop, y1, z + leanZ + Math.sin(a1) * rTop]
        this.addQuad(role, b0, t0, t1, b1, collide)
        if (rTop > 1e-3) this.addTri(role, topCenter, t1, t0, collide)
        if (rBottom > 1e-3) this.addTri(role, botCenter, b0, b1, collide)
      }
    })
  }

  /**
   * Tell the guards a level floor is here without drawing it: the same test addTri applies to a
   * drivable deck face. A fused deck draws a cut top but still opens rails over its whole disc.
   */
  addRouteFloor(a: V3, b: V3, c: V3): void {
    if (this.clearanceOnly) return
    if ((b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2])) this.guards.addSurface(this.clearance.owner, a, b, c)
  }

  /**
   * A drivable floor triangle that collides but is not drawn: what addTri does for a colliding
   * deck face, less the picture. Used when a fused floor is the collider and each deck is drawn whole.
   */
  addFloorCollider(a: V3, b: V3, c: V3): void {
    if (a === b || b === c || a === c) return
    if (this.collectFaces) {
      const upward = (b[2] - a[2]) * (c[0] - a[0]) > (b[0] - a[0]) * (c[2] - a[2])
      this.clearance.addFace(a, b, c, upward ? this.roadDepth : 0, upward)
    }
    if (this.clearanceOnly || !this.buildCollider) return
    const cb = this.colPos.length / 3
    this.colPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    this.colIdx.push(cb, cb + 1, cb + 2)
  }

  /** Part of a torus ring, from angle `from` to `to`, with its joints where the whole ring has them. */
  addTorusArc(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    majorR: number, minorR: number,
    segU: number, segV: number, from: number, to: number,
  ): void {
    const step = (Math.PI * 2) / segU
    const stops = [from]
    for (let k = Math.floor(from / step) + 1; k * step < to - 1e-6; k++) if (k * step > from + 1e-6) stops.push(k * step)
    stops.push(to)
    for (let i = 0; i + 1 < stops.length; i++) {
      const cu0 = Math.cos(stops[i]), su0 = Math.sin(stops[i])
      const cu1 = Math.cos(stops[i + 1]), su1 = Math.sin(stops[i + 1])
      for (let j = 0; j < segV; j++) {
        const v0 = (j / segV) * Math.PI * 2
        const v1 = ((j + 1) / segV) * Math.PI * 2
        const r0 = majorR + Math.cos(v0) * minorR, y0 = cy + Math.sin(v0) * minorR
        const r1 = majorR + Math.cos(v1) * minorR, y1 = cy + Math.sin(v1) * minorR
        this.addQuad(
          role,
          [cx + cu0 * r0, y0, cz + su0 * r0],
          [cx + cu1 * r0, y0, cz + su1 * r0],
          [cx + cu1 * r1, y1, cz + su1 * r1],
          [cx + cu0 * r1, y1, cz + su0 * r1],
          false,
        )
      }
    }
  }

  addTorusRing(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    majorR: number, minorR: number,
    segU: number, segV = 6,
  ): void {
    for (let i = 0; i < segU; i++) {
      const u0 = (i / segU) * Math.PI * 2
      const u1 = ((i + 1) / segU) * Math.PI * 2
      const cu0 = Math.cos(u0), su0 = Math.sin(u0)
      const cu1 = Math.cos(u1), su1 = Math.sin(u1)
      for (let j = 0; j < segV; j++) {
        const v0 = (j / segV) * Math.PI * 2
        const v1 = ((j + 1) / segV) * Math.PI * 2
        const r0 = majorR + Math.cos(v0) * minorR, y0 = cy + Math.sin(v0) * minorR
        const r1 = majorR + Math.cos(v1) * minorR, y1 = cy + Math.sin(v1) * minorR
        this.addQuad(
          role,
          [cx + cu0 * r0, y0, cz + su0 * r0],
          [cx + cu1 * r0, y0, cz + su1 * r0],
          [cx + cu1 * r1, y1, cz + su1 * r1],
          [cx + cu0 * r1, y1, cz + su0 * r1],
          false,
        )
      }
    }
  }

  /** The finished shape, FINISH_PIECE triangles at a time (#1511). */
  *finish(plan: SpaceBasePlan, lod: SpaceBaseLod): Generator<SliceStep, BuiltSpaceBase> {
    const meshes = {} as Record<ArchMaterialRole, RoleMeshData>
    let triCount = 0
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (const role of ALL_ARCH_ROLES) {
      const pArr = new Float32Array(this.pos[role])
      const iArr = new Uint32Array(this.idx[role])
      const nArr = new Float32Array(pArr.length)
      for (let i = 0; i < pArr.length; i += 3) {
        if (i % (9 * FINISH_PIECE) === 0) yield
        if (pArr[i] < min[0]) min[0] = pArr[i]
        if (pArr[i] > max[0]) max[0] = pArr[i]
        if (pArr[i + 1] < min[1]) min[1] = pArr[i + 1]
        if (pArr[i + 1] > max[1]) max[1] = pArr[i + 1]
        if (pArr[i + 2] < min[2]) min[2] = pArr[i + 2]
        if (pArr[i + 2] > max[2]) max[2] = pArr[i + 2]
      }
      for (let i = 0; i < iArr.length; i += 3) {
        if (i % (3 * FINISH_PIECE) === 0) yield
        const a = iArr[i] * 3, b = iArr[i + 1] * 3, c = iArr[i + 2] * 3
        const ux = pArr[b] - pArr[a], uy = pArr[b + 1] - pArr[a + 1], uz = pArr[b + 2] - pArr[a + 2]
        const vx = pArr[c] - pArr[a], vy = pArr[c + 1] - pArr[a + 1], vz = pArr[c + 2] - pArr[a + 2]
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        const l = Math.hypot(nx, ny, nz) || 1
        nx /= l; ny /= l; nz /= l
        nArr[a] = nx; nArr[a + 1] = ny; nArr[a + 2] = nz
        nArr[b] = nx; nArr[b + 1] = ny; nArr[b + 2] = nz
        nArr[c] = nx; nArr[c + 1] = ny; nArr[c + 2] = nz
      }
      let set = 0
      for (const [vertex, normal] of this.normalOverrides[role] ?? []) {
        if (set++ % (3 * FINISH_PIECE) === 0) yield
        nArr.set(normal, vertex * 3)
      }
      triCount += iArr.length / 3
      meshes[role] = { positions: pArr, normals: nArr, indices: iArr, avenueRanges: this.avenueRanges[role], ...(role === 'trim' && this.glassRanges.length ? { glassRanges: this.glassRanges } : {}) }
    }
    yield
    return {
      plan,
      lod,
      meshes,
      collider: {
        loop: this.loop, roadEnd: this.roadEnd,
        banked: this.hasBankedRoad || undefined,
        vertices: new Float32Array(this.colPos),
        indices: new Uint32Array(this.colIdx),
        guards: this.guardIdx.length ? { vertices: new Float32Array(this.guardPos), indices: new Uint32Array(this.guardIdx) } : undefined,
        rails: this.rails.length ? this.rails : undefined,
        shell: this.shellIdx.length ? { vertices: new Float32Array(this.shellPos), indices: new Uint32Array(this.shellIdx) } : undefined,
        solids: this.solids,
      },
      biosphereDomes: this.biosphereDomes,
      triangleCount: triCount,
      bounds: { min, max },
    }
  }
}

/** Tapered ground plinth retaining skirt so every station anchors solidly into rolling terrain. */
function emitPlinth(
  m: MeshCollector,
  p: PlinthSkirtSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const { x, y, z, topRadius, bottomRadius, depth, yaw = 0 } = p
  const sides = lod <= 1 ? p.sides : lod === 2 ? Math.max(8, Math.round(p.sides * 0.6)) : Math.max(8, Math.round(p.sides * 0.45))
  const yTop = y - 0.12
  let yBot = y - depth
  if (localGroundY) {
    for (let i = 0; i < 8; i++) {
      const a = yaw + (i / 8) * Math.PI * 2
      const gx = x + Math.cos(a) * bottomRadius
      const gz = z + Math.sin(a) * bottomRadius
      yBot = Math.min(yBot, localGroundY(gx, gz) - 4.0)
    }
  }
  for (let i = 0; i < sides; i++) {
    const a0 = yaw + (i / sides) * Math.PI * 2
    const a1 = yaw + ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const t0: V3 = [x + c0 * topRadius, yTop, z + s0 * topRadius]
    const t1: V3 = [x + c1 * topRadius, yTop, z + s1 * topRadius]
    const b0: V3 = [x + c0 * bottomRadius, yBot, z + s0 * bottomRadius]
    const b1: V3 = [x + c1 * bottomRadius, yBot, z + s1 * bottomRadius]
    m.addQuad('trim', b0, t0, t1, b1, true)
  }
}

/** How far outside a deck's edge its glowing rim runs, m. */
const DECK_RIM_OFFSET = 0.08

/** The highest floor under a height that a column's whole foot can stand on, or undefined where there is none. */
type FloorUnder = (x: number, z: number, below: number) => number | undefined
const FOOT = 1.85
/** What is inlaid in a floor, such as a plaza's star (0.41 m), is no obstacle to a column's foot, m. */
const INLAY = 0.45

/**
 * The floors in what a player built: its decks and its hangars' roofs (#542). A deck stacked on another stands on that
 * one. Going on down to the soil, its columns would run through a paved floor, were refused, and it hung in the air.
 */
function floorsIn(primitives: readonly ArchPrimitive[]): FloorUnder {
  return (x, z, below) => {
    let floor: number | undefined
    for (const p of primitives) {
      if (p.kind !== 'deck' && p.kind !== 'room') continue
      const top = p.kind === 'deck' ? p.y : p.y + p.ceilingHeight + 1.0
      if (top > below || (floor !== undefined && top <= floor)) continue
      const dx = x - p.x, dz = z - p.z
      if (p.kind === 'deck') {
        const r = Math.hypot(dx, dz), inner = p.innerRadius ?? 0
        if (r + FOOT > p.radius * Math.cos(Math.PI / p.sides) || (inner > 0 && r - FOOT < inner)) continue
      } else {
        const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw)
        if (Math.abs(dx * cos - dz * sin) + FOOT > p.halfWidth || Math.abs(dx * sin + dz * cos) + FOOT > p.length * 0.5) continue
      }
      floor = top
    }
    return floor
  }
}

type Circle = readonly [x: number, z: number, radius: number, bottom: number, top: number]

/** Where a column would be in the way: in front of a door, in a pool, and where a ramp or a bridge arrives. */
function* keptFree(p: ArchPrimitive): Generator<Circle> {
  switch (p.kind) {
    case 'ramp':
    case 'skybridge': {
      const ends = p.kind === 'skybridge' ? [p.from, p.to] : [...(p.groundEntry ? [] : [p.points[0]]), p.points[p.points.length - 1]]
      for (const [x, y, z] of ends) yield [x, z, p.halfWidth + 1, y + 0.3, y + LEVIATHAN_MIN_CEILING]
      return
    }
    case 'room':
    case 'dome':
    case 'onion-dome': {
      const half = p.portalHalfWidth ?? 0, high = p.portalHeight ?? 0
      if (half <= 0 || high <= 0 || p.kind === 'dome' && p.biosphere) return
      const out = p.kind === 'room' ? p.length * 0.5 : p.radius, yaw = p.yaw ?? 0
      const sides = p.kind !== 'room' && (p.portalAxes ?? 4) === 4 ? 4 : 2
      for (let i = 0; i < sides; i++) {
        const a = yaw + i * Math.PI * 2 / sides
        yield [p.x + Math.sin(a) * out, p.z + Math.cos(a) * out, half + 1, p.y, p.y + high]
      }
      return
    }
    case 'oasis-pool': yield [p.x, p.z, p.radius, p.y, p.y + 1]
  }
}

function emitDeck(
  m: MeshCollector,
  d: DeckSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
  fused?: FusedDeck,
  fuseDrawn = true,
  floorUnder?: FloorUnder,
): void {
  const { x, y, z, radius, innerRadius = 0, thickness, yaw = 0, guardRails, railHeight = 1.15 } = d
  // Keep LOD0 and LOD1 polygon counts identical on drivable decks so LOD0 rims & railings match the LOD1 Rapier collider.
  const sides = deckSideCount(d, lod)
  const yTop = y, yBot = y - thickness
  // By its height in the base alone, a floor laid uphill of the first one lost its rim: an open ring 1.6 m wide was left
  // between it and its foundation (#542). What a player lays asks for the rim.
  const isGroundPlaza = d.apron ?? (innerRadius <= 0.2 && y > 0.08 && y <= 0.65)
  const toe = d.apron ? yTop - 0.4 : -0.15
  const apronR = radius + 2.0
  for (let i = 0; i < sides; i++) {
    const a0 = yaw + (i / sides) * Math.PI * 2
    const a1 = yaw + ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const oT0: V3 = [x + c0 * radius, yTop, z + s0 * radius]
    const oT1: V3 = [x + c1 * radius, yTop, z + s1 * radius]
    const oB0: V3 = [x + c0 * (radius * 0.96), yBot, z + s0 * (radius * 0.96)]
    const oB1: V3 = [x + c1 * (radius * 0.96), yBot, z + s1 * (radius * 0.96)]
    m.addQuad('shell', oB0, oT0, oT1, oB1, !isGroundPlaza)
    if (innerRadius > 0.2) {
      const iT0: V3 = [x + c0 * innerRadius, yTop, z + s0 * innerRadius]
      const iT1: V3 = [x + c1 * innerRadius, yTop, z + s1 * innerRadius]
      const iB0: V3 = [x + c0 * innerRadius, yBot, z + s0 * innerRadius]
      const iB1: V3 = [x + c1 * innerRadius, yBot, z + s1 * innerRadius]
      // Upward-facing ring deck top (+Y normal) and downward-facing underside (-Y, non-colliding).
      m.addQuad('deck', iT0, iT1, oT1, oT0, true)
      m.addQuad('shell', oB0, oB1, iB1, iB0, false)
      m.addQuad('shell', iT0, iB0, iB1, iT1, true)
    } else {
      // A deck fused with a level neighbour gets its cut top below; the rails still see the whole
      // disc. With the player's setting off the whole top is drawn here, and does not collide.
      if (fused) {
        m.addRouteFloor([x, yTop, z], oT1, oT0)
        if (!fuseDrawn) m.addTri('deck', [x, yTop, z], oT1, oT0, false)
      } else m.addTri('deck', [x, yTop, z], oT1, oT0, true)
      m.addTri('shell', [x, yBot, z], oB0, oB1, false)
      // Gentle drivable perimeter bevel apron on ground plazas so low-clearance vehicles roll onto the plaza smoothly.
      if (isGroundPlaza) {
        const ax0 = x + c0 * apronR, az0 = z + s0 * apronR
        const ax1 = x + c1 * apronR, az1 = z + s1 * apronR
        const g0 = localGroundY ? Math.min(toe, localGroundY(ax0, az0) - 0.12) : toe
        const g1 = localGroundY ? Math.min(toe, localGroundY(ax1, az1) - 0.12) : toe
        const toeY0 = Math.max(yTop - 0.70, g0)
        const toeY1 = Math.max(yTop - 0.70, g1)
        const aB0: V3 = [ax0, toeY0, az0]
        const aB1: V3 = [ax1, toeY1, az1]
        m.addQuad('deck', oT0, oT1, aB1, aB0, true)
        // Over the edge of a deck it hangs in the open, where somebody below looks up at it.
        if (d.apron && localGroundY && Math.max(toeY0 - localGroundY(ax0, az0), toeY1 - localGroundY(ax1, az1)) > 0.3) m.addQuad('shell', aB0, aB1, oB1, oB0, false)
      }
    }

    if (guardRails && y > 1.5) {
      m.addGuard(oT0, oT1, railHeight, 0.34, true, c0 + c1, s0 + s1)
      if (innerRadius > 0.2) {
        const q0: V3 = [x + c0 * innerRadius, yTop, z + s0 * innerRadius]
        const q1: V3 = [x + c1 * innerRadius, yTop, z + s1 * innerRadius]
        m.addGuard(q0, q1, railHeight, 0.34, true, -c0 - c1, -s0 - s1)
      }
    }
  }
  if (fused) {
    // One floor over the overlap (deckFuse.ts). Rails were told about the whole disc above, so
    // these faces are not offered to the guards a second time. They always collide, in the same
    // order, whatever is drawn: the collider must not depend on a player's own setting.
    const route = m.routeSurface
    m.routeSurface = false
    const floor = (a: V3, b: V3, c: V3) => { if (fuseDrawn) m.addTri('deck', a, b, c, true); else m.addFloorCollider(a, b, c) }
    for (const poly of fused.top) {
      const at = (p: readonly [number, number]): V3 => [p[0], yTop, p[1]]
      if (poly.length === 3) { floor(at(poly[0]), at(poly[1]), at(poly[2])); continue }
      // Corners shared with a neighbour can lie along one side, so fan from the middle: no
      // triangle is flat and every shared corner stays a corner.
      let mx = 0, mz = 0
      for (const p of poly) { mx += p[0]; mz += p[1] }
      const middle: V3 = [mx / poly.length, yTop, mz / poly.length]
      for (let i = 0; i < poly.length; i++) floor(middle, at(poly[i]), at(poly[(i + 1) % poly.length]))
    }
    m.routeSurface = route
  }
  if (d.glowRim && lod <= 2 && fused && fuseDrawn) {
    // The rim runs only round the outside of the fused floor.
    const segV = lod === 0 ? 7 : 5
    for (const [from, to] of fused.rim) m.addTorusArc('glow', x, yTop - thickness * 0.25, z, radius + DECK_RIM_OFFSET, 0.16, sides, segV, from, to)
  } else if (d.glowRim && lod <= 2) {
    const segV = lod === 0 ? 7 : 5
    m.addTorusRing('glow', x, yTop - thickness * 0.25, z, radius + 0.08, 0.16, sides, segV)
    if (innerRadius > 0.2) {
      m.addTorusRing('glow', x, yTop - thickness * 0.25, z, innerRadius - 0.08, 0.14, sides, segV)
    }
  }
  if (d.columns && d.columns > 0 && yBot > 0.2) {
    const colR = innerRadius > 0 ? (radius + innerRadius) * 0.5 : radius * 0.72
    const colSides = lod === 0 ? 12 : lod === 1 ? 8 : lod === 2 ? 6 : 5
    const stride = Math.PI * 2 / d.columns
    for (let i = 0; i < d.columns; i++) {
      const nominal = yaw + (i + 0.5) * stride
      m.deferSupport(() => {
        for (const offset of [0, -0.15, 0.15, -0.3, 0.3, -0.45, 0.45]) {
          const angle = nominal + offset * stride
          const cx = x + Math.cos(angle) * colR, cz = z + Math.sin(angle) * colR
          const floor = floorUnder?.(cx, cz, yBot - 1), standing = floor !== undefined
          const colBot = standing ? floor - 0.2 : footingBottomY(cx, cz, -6, localGroundY)
          if (!m.acceptSupport(cx, cz, FOOT, standing ? floor + INLAY : colBot, yBot + 0.05, standing)) continue
          m.addCylinder('shell', cx, colBot, cz, 1.4, 0.95, yBot - colBot + 0.05, colSides, true)
          if (lod === 0) {
            const groundY = standing ? () => floor : localGroundY
            const gCenter = groundY ? groundY(cx, cz) : 0
            const gMin = groundY
              ? Math.min(gCenter, groundY(cx - FOOT, cz), groundY(cx + FOOT, cz), groundY(cx, cz - FOOT), groundY(cx, cz + FOOT))
              : 0
            const gMax = groundY
              ? Math.max(gCenter, groundY(cx - FOOT, cz), groundY(cx + FOOT, cz), groundY(cx, cz - FOOT), groundY(cx, cz + FOOT))
              : 0
            const collarTop = Math.min(yBot - 0.45, gMax + 0.80)
            const collarBot = Math.min(collarTop - 0.95, gMin - 0.35)
            m.addCylinder('accent', cx, yBot - 1.1, cz, 0.98, 1.55, 1.12, colSides, false)
            m.addCylinder('trim', cx, collarBot, cz, FOOT, 1.42, Math.max(0.95, collarTop - collarBot), colSides, false)
          }
          if (lod <= 1) m.addTorusRing('glow', cx, yBot - 0.8, cz, 1.15, 0.14, lod === 0 ? 14 : 10, 5)
          break
        }
      })
    }
  }
}

// Follow the slope of each launch panel. The same arrow runs across the deck for
// the driver and down each fascia for anyone looking up from the avenue (#1379).
function launchChevron(
  m: MeshCollector, role: ArchMaterialRole, a: V3, b: V3, c: V3, d: V3,
  start: number, depth: number, lift: number,
): void {
  const at = (u: number, t: number): V3 => {
    const axis = (i: number) => (a[i] + (b[i] - a[i]) * u) * (1 - t) + (c[i] + (d[i] - c[i]) * u) * t
    return [axis(0), axis(1) + lift, axis(2)]
  }
  const tip = start + 0.43
  const nose = at(0.5, tip), front = at(0.5, tip + depth)
  m.addQuad(role, at(0.08, start), nose, front, at(0.08, start + depth))
  m.addQuad(role, nose, at(0.92, start), at(0.92, start + depth), front)
}

function emitRibbon(
  m: MeshCollector,
  road: ResolvedRoad,
  thickness: number,
  closed: boolean,
  curbHeight: number,
  supportEvery: number,
  glowRails: boolean,
  guardRails: boolean,
  railHeight: number,
  openTip: boolean,
  lod: SpaceBaseLod,
  localGroundY: ((lx: number, lz: number) => number) | undefined,
  /**
   * It comes up from the ground: its sides go down into it there, and its first section has no rails to drive in between.
   * 'ground' for a foot that may stand uphill of the base's own level (RampSpec.terrainFooting).
   */
  foot: boolean | 'ground',
): void {
  const pts = road.points
  const n = pts.length
  if (n < 2) return
  const count = closed ? n : n - 1
  const { left: edgeL, right: edgeR, rightVecs } = road.edges
  const bankAngles = road.bankAngles
  if (bankAngles.some(angle => Math.abs(angle) >= 0.04)) m.hasBankedRoad = true
  // The two Geodesic climbs meet on a level bend before either starts to
  // rise. Guard the curve all the way to the adjoining road, but leave the
  // straight approach apron open. The join solver trims both at the crossing.
  const firstTurn = !closed && guardRails && !openTip
    ? rightVecs.findIndex(([x, z], i) => i > 0 && x * rightVecs[i - 1][0] + z * rightVecs[i - 1][1] < 1 - 1e-6)
    : -1
  // A low spot in the centreline can be surrounded by exposed shoulders.
  // Keep each side continuous from its first drop to its last. RouteGuards
  // cuts the actual intersections afterwards, including the landing mouths.
  const guardSpan = (side: V3[], sign: number): [number, number] => {
    let first = count, last = -1
    if (!guardRails) return [first, last]
    for (let i = 0; i < n; i++) {
      const [x, y, z] = side[i]
      const [nx, nz] = rightVecs[i]
      const p = pts[i]
      const exposed = localGroundY
        ? p[1] - localGroundY(p[0], p[2]) > 0.45 ||
          y - localGroundY(x + sign * nx * GUARD_HALF_THICKNESS, z + sign * nz * GUARD_HALF_THICKNESS) > 0.45
        : y > 0.35
      if (!exposed) continue
      if (closed) return [0, count - 1]
      first = Math.min(first, i - 1)
      last = i
    }
    if (last >= 0 && firstTurn >= 0) first = Math.min(first, firstTurn)
    return [first, last]
  }
  const [firstL, lastL] = guardSpan(edgeL, -1)
  const [firstR, lastR] = guardSpan(edgeR, 1)
  const up: V3 = [0, 1, 0]
  const normals = m.clearanceOnly ? new Map<V3, V3>() : ribbonNormals(road.sections.flat())
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n
    const p0 = pts[i], p1 = pts[j]
    const r0 = rightVecs[i], r1 = rightVecs[j]
    const lT0 = edgeL[i], rT0 = edgeR[i]
    const lT1 = edgeL[j], rT1 = edgeR[j]
    // Ground-entry ramp segments extend their foundation skirt below actual local terrain so
    // side-slopes never show a floating gap beneath the ramp edges (#552).
    // Follow each banked shoulder's own height so tilted turns preserve uniform box-girder depth (#1696).
    let lBotY0 = lT0[1] - thickness, rBotY0 = rT0[1] - thickness
    let lBotY1 = lT1[1] - thickness, rBotY1 = rT1[1] - thickness
    if (localGroundY && foot && i < 4) {
      const g0 = Math.min(localGroundY(lT0[0], lT0[2]), localGroundY(p0[0], p0[2]), localGroundY(rT0[0], rT0[2]))
      const g1 = Math.min(localGroundY(lT1[0], lT1[2]), localGroundY(p1[0], p1[2]), localGroundY(rT1[0], rT1[2]))
      if (p0[1] < 3.2 || p1[1] < 3.2 || (foot === 'ground' && (p0[1] - g0 < 3.2 || p1[1] - g1 < 3.2))) {
        lBotY0 = Math.min(lBotY0, g0 - 0.8)
        rBotY0 = Math.min(rBotY0, g0 - 0.8)
        lBotY1 = Math.min(lBotY1, g1 - 0.8)
        rBotY1 = Math.min(rBotY1, g1 - 0.8)
      }
    }
    const base = (edge: V3, center: readonly [number, number, number], y: number): V3 => [
      center[0] + (edge[0] - center[0]) * 0.88, y, center[2] + (edge[2] - center[2]) * 0.88,
    ]
    const lB0 = base(lT0, p0, lBotY0), rB0 = base(rT0, p0, rBotY0)
    const lB1 = base(lT1, p1, lBotY1), rB1 = base(rT1, p1, rBotY1)

    for (const [a, b, c] of road.sections[i]) {
      m.addTri('deck', a, b, c, true, [normals.get(a) ?? up, normals.get(b) ?? up, normals.get(c) ?? up])
    }
    m.addQuad('shell', rB0, lB0, lB1, rB1, false)
    m.addQuad('shell', lB0, lT0, lT1, lB1, true)
    m.addQuad('shell', rT0, rB0, rB1, rT1, true)

    if (openTip && !m.clearanceOnly && i >= count - 3) {
      launchChevron(m, 'trim', lT0, rT0, lT1, rT1, 0.05, 0.42, 0.025)
      if (lod <= 1) {
        launchChevron(m, 'glow', lT0, rT0, lT1, rT1, 0.2, 0.12, 0.045)
        // The sides flare out toward the top. A small drop brings the arrow outside the slab.
        launchChevron(m, 'glow', lB0, lT0, lB1, lT1, 0.08, 0.31, -0.065)
        launchChevron(m, 'glow', rT0, rB0, rT1, rB1, 0.08, 0.31, -0.065)
      }
      if (i === count - 1) {
        m.addQuad('trim', lB1, lT1, rT1, rB1)
        m.addBeam('glow', lT1, rT1, 0.18, false)
        m.addBeam('glow', lT0, lT1, 0.18, false)
        m.addBeam('glow', rT0, rT1, 0.18, false)
      }
    }

    // Keep the fitted footprint through a join where the deck replaces the ribbon top.
    // The donor approach still defines the opening in the recipient's guard.
    m.addGuardApproach(i, road.approach[i])
    const groundEntryFlare = foot && !closed && i === 0 && (p0[1] <= 0.45 || (localGroundY ? p0[1] - localGroundY(p0[0], p0[2]) <= 0.55 : false))
    if (guardRails && !groundEntryFlare && !(openTip && i === count - 1)) {
      const outwardX = r0[0] + r1[0], outwardZ = r0[1] + r1[1]
      const adjacent: [number, number, number] = [i, closed ? (i + count - 1) % count : i - 1, closed ? (i + 1) % count : i + 1]
      if (i >= firstL && i <= lastL) m.addGuard(edgeL[i], edgeL[j], railHeight, curbHeight, glowRails, -outwardX, -outwardZ, adjacent)
      if (i >= firstR && i <= lastR) m.addGuard(edgeR[i], edgeR[j], railHeight, curbHeight, glowRails, outwardX, outwardZ, adjacent)
    }
  }
  if (supportEvery > 0) {
    const sides = lod === 0 ? 12 : lod === 1 ? 8 : lod === 2 ? 6 : 5
    for (let i = supportEvery; i < count; i += supportEvery) {
      m.deferSupport(() => {
        // Search either side of the nominal station, staying inside its share of the span.
        for (const offset of [0, -0.15, 0.15, -0.3, 0.3, -0.45, 0.45]) {
          const station = i + offset * supportEvery
          if (station <= 0 || station >= count) continue
          const k = Math.floor(station), t = station - k
          const a = pts[k], b = pts[(k + 1) % n]
          const x = a[0] + (b[0] - a[0]) * t, z = a[2] + (b[2] - a[2]) * t
          const bankAt = (bankAngles[k] ?? 0) + ((bankAngles[(k + 1) % n] ?? 0) - (bankAngles[k] ?? 0)) * t
          // Recess the level pylon cap beneath the tilted soffit on banked turns (#1696, matching perilune.ts).
          const bankRecess = 1.32 * Math.abs(Math.tan(bankAt))
          const top = a[1] + (b[1] - a[1]) * t - thickness - bankRecess
          if (top - (localGroundY?.(x, z) ?? 0) < 0.75) continue
          const bottom = footingBottomY(x, z, -6, localGroundY)
          if (!m.acceptSupport(x, z, 1.32, bottom, top + 0.05)) continue
          m.addCylinder('shell', x, bottom, z, 1.15, 0.85, top - bottom + 0.05, sides, true)
          if (lod === 0) m.addCylinder('accent', x, top - 0.85, z, 0.88, 1.32, 0.88, sides, false)
          if (lod <= 1) m.addTorusRing('glow', x, top - 0.5, z, 1, 0.12, lod === 0 ? 12 : 8, 5)
          if (bankRecess > 0.08 && lod <= 2) {
            // Angled twin cradle struts meeting the banked soffit cleanly without poking through the deck.
            const rk = rightVecs[k], rj = rightVecs[(k + 1) % n]
            const rx = rk[0] + (rj[0] - rk[0]) * t, rz = rk[1] + (rj[1] - rk[1]) * t
            const rl = Math.hypot(rx, rz) || 1
            const ux = rx / rl, uz = rz / rl
            const tanB = Math.tan(bankAt)
            const centerY = a[1] + (b[1] - a[1]) * t - thickness
            for (const side of [-1, 1]) {
              const arm = 2.4 * side
              const sx = x + ux * arm, sz = z + uz * arm
              const sy = centerY - arm * tanB + 0.08
              m.addBeam('shell', [x, top - 0.35, z], [sx, sy, sz], 0.32, false)
            }
          }
          break
        }
      })
    }
  }
}

/** Keep the graded ground ahead of a ramp open even where there is no deck mesh. */
function addGroundApproach(
  clearance: SupportClearance, ramp: RampSpec, localGroundY?: (x: number, z: number) => number,
): void {
  const [toe, next] = ramp.points
  if (!next || (!ramp.groundEntry && toe[1] > 1.5)) return
  const dx = next[0] - toe[0], dz = next[2] - toe[2]
  const length = Math.hypot(dx, dz)
  if (length < 1e-4) return
  const section = (distance: number, side: number): V3 => {
    const offset = side * ramp.halfWidth
    const x = toe[0] - (dx * distance + dz * offset) / length
    const z = toe[2] - (dz * distance - dx * offset) / length
    return [x, localGroundY?.(x, z) ?? 0, z]
  }
  for (let at = 0; at < RAMP_APPROACH; at += 2) {
    const a = section(at, -1), b = section(at, 1)
    const c = section(at + 2, 1), d = section(at + 2, -1)
    clearance.addFace(a, b, c, 0, true)
    clearance.addFace(a, c, d, 0, true)
  }
}

/** Draw a terrain decal as one ribbon, a row of it at a time (#1511). Its inlays never enter the base collider. */
function* emitAvenue(
  m: MeshCollector, avenue: AvenueSpec, ground?: LocalGround, grid?: AvenueTerrainGrid,
): Generator<SliceStep, void> {
  const { points, halfWidth } = avenue
  const { left, right } = ribbonEdges(points, halfWidth, false)
  const bands = [0, 0.025, 0.037, 0.07, 0.28, 0.496, 0.504, 0.72, 0.93, 0.963, 0.975, 1]
  let role: ArchMaterialRole = 'trim'
  const normalAt = ground && !m.clearanceOnly ? avenueNormalSampler(ground, grid) : undefined
  const emit = (a: V3, b: V3, c: V3) => {
    const normals = normalAt ? [normalAt(a), normalAt(b), normalAt(c)] as const : undefined
    m.addTri(role, a, b, c, false, normals, role === 'deck' || role === 'trim')
    if (m.collectFaces) m.clearance.addFace(a, b, c, 0, true)
  }
  const triangle = ground && grid ? terrainAvenueSurface(grid, ground, emit) : emit
  const row = (i: number) => bands.map((t): V3 => {
    const x = left[i][0] + (right[i][0] - left[i][0]) * t
    const z = left[i][2] + (right[i][2] - left[i][2]) * t
    return [x, (ground?.(x, z) ?? points[i][1]) + 0.025, z]
  })
  let distance = 0
  let b = row(0)
  for (let i = 1; i < points.length; i++) {
    const a = b
    b = row(i)
    const step = Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2])
    const laneDash = (distance + step * 0.5) % 12 < 5
    for (let j = 1; j < bands.length; j++) {
      role = j === 2 || j === 10 ? 'glow' : j === 6 && laneDash ? 'accent'
        : j <= 3 || j >= 9 ? 'deck' : 'trim'
      triangle(a[j - 1], a[j], b[j])
      triangle(a[j - 1], b[j], b[j - 1])
    }
    distance += step
    yield
  }
}

function emitRamp(
  m: MeshCollector,
  r: RampSpec,
  lod: SpaceBaseLod,
  road: ResolvedRoad,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  emitRibbon(
    m, road, r.thickness, false,
    r.curbHeight ?? 0.35, columnEvery(r, r.points.length), Boolean(r.glowRails),
    Boolean(r.guardRails), r.railHeight ?? 1.15, Boolean(r.openTip), lod, localGroundY, r.terrainFooting ? 'ground' : r.groundEntry !== false,
  )
}

function emitOverpass(
  m: MeshCollector,
  o: OverpassSpec,
  lod: SpaceBaseLod,
  road: ResolvedRoad,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const step = columnEvery(o, o.points.length)
  emitRibbon(
    m, road, o.thickness, Boolean(o.closed),
    0.42, step, Boolean(o.glowRails),
    Boolean(o.guardRails), o.railHeight ?? 1.15, false, lod, localGroundY, !o.closed,
  )
}

function emitSkybridge(
  m: MeshCollector,
  s: SkybridgeSpec,
  lod: SpaceBaseLod,
  road: ResolvedRoad,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const supportStep = columnEvery(s, road.points.length)
  emitRibbon(
    m, road, s.thickness, false,
    0.42, supportStep, s.glowRails ?? true,
    s.guardRails ?? true, s.railHeight ?? 1.18, false, lod, localGroundY,
    // From deck to deck: by its height over the base's own level alone, the bridge from a pad on a hill walled off the
    // valley under its first half (#1507).
    false,
  )
}

function emitRoom(m: MeshCollector, r: RoomSpec, lod: SpaceBaseLod): void {
  const { x, y, z, yaw, halfWidth, length, ceilingHeight, wallThickness, portalHalfWidth, portalHeight, ribCount = 6 } = r
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const halfL = length * 0.5

  // Drivable hangar floor slab (with outward-wound +Y top surface) + smooth portal entry bevels.
  m.addBox('deck', x, y - 0.35, z, halfWidth + wallThickness, 0.35, halfL, yaw, true)
  const bevelRun = 1.4
  const bevelDrop = -0.22
  m.addQuad(
    'deck',
    pt(-portalHalfWidth, 0, halfL),
    pt(-portalHalfWidth, bevelDrop, halfL + bevelRun),
    pt(portalHalfWidth, bevelDrop, halfL + bevelRun),
    pt(portalHalfWidth, 0, halfL),
    true,
  )
  m.addQuad(
    'deck',
    pt(-portalHalfWidth, bevelDrop, -halfL - bevelRun),
    pt(-portalHalfWidth, 0, -halfL),
    pt(portalHalfWidth, 0, -halfL),
    pt(portalHalfWidth, bevelDrop, -halfL - bevelRun),
    true,
  )

  const terraceTopY = ceilingHeight + 1.0
  const archSteps = lod === 0 ? 14 : lod === 1 ? 10 : lod === 2 ? 7 : 5
  const lenSteps = lod <= 1 ? ribCount : Math.max(2, Math.round(ribCount * 0.5))
  for (let iz = 0; iz < lenSteps; iz++) {
    const z0 = -halfL + (iz / lenSteps) * length
    const z1 = -halfL + ((iz + 1) / lenSteps) * length
    const inSkylight = Boolean(r.skylight) && iz >= 1 && iz < lenSteps - 1
    for (let ia = 0; ia < archSteps; ia++) {
      const a0 = (ia / archSteps) * Math.PI
      const a1 = ((ia + 1) / archSteps) * Math.PI
      const crownFrac = (ia + 0.5) / archSteps
      const isCrown = crownFrac > 0.38 && crownFrac < 0.62
      const role: ArchMaterialRole = inSkylight && isCrown ? 'glass' : 'shell'
      const innerR0X = Math.cos(a0) * halfWidth, innerR0Y = Math.sin(a0) * ceilingHeight
      const innerR1X = Math.cos(a1) * halfWidth, innerR1Y = Math.sin(a1) * ceilingHeight
      // Keep outer vault crown strictly below the flat roof terrace/skylight slab so it never pokes through.
      const outerR0X = Math.cos(a0) * (halfWidth + wallThickness)
      const outerR0Y = Math.min(terraceTopY - 0.04, Math.sin(a0) * (ceilingHeight + 1.2))
      const outerR1X = Math.cos(a1) * (halfWidth + wallThickness)
      const outerR1Y = Math.min(terraceTopY - 0.04, Math.sin(a1) * (ceilingHeight + 1.2))
      m.addQuad(role, pt(outerR0X, outerR0Y, z0), pt(outerR1X, outerR1Y, z0), pt(outerR1X, outerR1Y, z1), pt(outerR0X, outerR0Y, z1), !(inSkylight && isCrown))
      m.addQuad(role, pt(innerR1X, innerR1Y, z0), pt(innerR0X, innerR0Y, z0), pt(innerR0X, innerR0Y, z1), pt(innerR1X, innerR1Y, z1), role === 'shell')
    }
    if (lod <= 1) {
      for (let ia = 0; ia < archSteps; ia++) {
        const a0 = (ia / archSteps) * Math.PI
        const a1 = ((ia + 1) / archSteps) * Math.PI
        const rx0 = Math.cos(a0) * (halfWidth - 0.15), ry0 = Math.sin(a0) * (ceilingHeight - 0.15)
        const rx1 = Math.cos(a1) * (halfWidth - 0.15), ry1 = Math.sin(a1) * (ceilingHeight - 0.15)
        m.addQuad('glow', pt(rx0, ry0, z0 - 0.18), pt(rx1, ry1, z0 - 0.18), pt(rx1, ry1, z0 + 0.18), pt(rx0, ry0, z0 + 0.18), false)
      }
    }
  }

  // Flat drivable roof sky-terrace flanks + flush collidable crystal skylight roof strip across crown (#552, #542 rail gaps).
  const skyHalfW = halfWidth * 0.28
  if (r.skylight) {
    m.addQuad(
      'glass',
      pt(-skyHalfW, terraceTopY, -halfL * 0.94),
      pt(-skyHalfW, terraceTopY, halfL * 0.94),
      pt(skyHalfW, terraceTopY, halfL * 0.94),
      pt(skyHalfW, terraceTopY, -halfL * 0.94),
      true,
    )
  }
  for (const side of [-1, 1]) {
    const flank = roomRoofFlank(r, side)
    const [bx, by, bz] = pt(flank.center, flank.height - 0.35, 0)
    m.addBox('deck', bx, by, bz, flank.halfWidth, 0.35, flank.halfLength, yaw, true)
    const railX = flank.center + side * flank.halfWidth
    const p0 = pt(railX, flank.height, -flank.halfLength), p1 = pt(railX, flank.height, flank.halfLength)
    const inside = pt(flank.center, flank.height, -flank.halfLength)
    m.addGuard(p0, p1, 1.18, 0.34, true, p0[0] - inside[0], p0[2] - inside[2])
  }

  for (const end of [-1, 1]) {
    const ez = end * halfL
    const wingW = (halfWidth - portalHalfWidth) * 0.5
    if (wingW > 0.2) {
      for (const side of [-1, 1]) {
        const [wx, wy, wz] = pt(side * (portalHalfWidth + wingW), portalHeight * 0.5, ez)
        m.addBox('trim', wx, wy, wz, wingW, portalHeight * 0.5, 0.7, yaw, true)
      }
    }
    const lintelH = Math.max(0.8, (ceilingHeight - portalHeight) * 0.5)
    const [lx, ly, lz] = pt(0, portalHeight + lintelH, ez)
    m.addBox('accent', lx, ly, lz, portalHalfWidth + 1.4, lintelH, 0.65, yaw, true)
  }

  if (r.interiorBalconies && lod <= 2) {
    const balcY = 5.4
    const balcW = Math.max(2.2, (halfWidth - portalHalfWidth - 1.2) * 0.5)
    for (const side of [-1, 1]) {
      const [bx, by, bz] = pt(side * (halfWidth - balcW - 0.5), balcY, 0)
      m.addBox('deck', bx, by, bz, balcW, 0.35, halfL * 0.78, yaw, true)
    }
  }
}

/**
 * Build a unit regular icosahedron oriented with a vertex cleanly at the north pole (0, 1, 0),
 * so frequency-2 and frequency-3 Buckminster Fuller geodesic domes sit symmetrically level.
 */
function buildPolarIcosahedron(): { verts: V3[]; faces: [number, number, number][] } {
  const lat = Math.atan(0.5) // ~26.565 deg
  const c = Math.cos(lat), s = Math.sin(lat)
  const verts: V3[] = [[0, 1, 0]]
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2
    verts.push([Math.cos(a) * c, s, Math.sin(a) * c])
  }
  for (let i = 0; i < 5; i++) {
    const a = ((i + 0.5) / 5) * Math.PI * 2
    verts.push([Math.cos(a) * c, -s, Math.sin(a) * c])
  }
  verts.push([0, -1, 0])

  const faces: [number, number, number][] = []
  for (let i = 0; i < 5; i++) {
    const ni = (i + 1) % 5
    // North cap
    faces.push([0, 1 + ni, 1 + i])
    // Upper equatorial belt
    faces.push([1 + i, 1 + ni, 6 + i])
    // Lower equatorial belt
    faces.push([1 + ni, 6 + ni, 6 + i])
    // South cap
    faces.push([11, 6 + i, 6 + ni])
  }
  return { verts, faces }
}

const POLAR_ICO = buildPolarIcosahedron()

/**
 * Emit lush procedural interior garden inside a Buckminster Fuller Biosphere Greenhouse Dome:
 * tiered terraced soil planters, glowing center spring, arching radial ferns, Fibonacci agave /
 * succulent rosettes, and glowing alien botanical blossoms (all merged into static buffers!).
 */
function emitBiosphereGarden(m: MeshCollector, d: DomeSpec, bio: BiosphereSpec, lod: SpaceBaseLod): void {
  // Always record the biosphere dome anchor (needed for mist/butterflies even on simplified LODs).
  m.biosphereDomes.push({
    x: d.x, y: d.y, z: d.z, radius: d.radius,
    seed: bio.seed,
    butterflies: bio.butterflies,
    mistColor: bio.mistColor ?? '#86f2ff',
  })
  // Horizon silhouette (LOD3) omits interior terrarium garden meshes entirely.
  if (lod >= 3) return

  const next = archRng(bio.seed ^ 0x55aa33cc)
  const { x, y, z, radius } = d
  const usableR = radius * 0.84
  // How far from the middle a leaf may reach. The glass is flat panes, whose middles stand at 0.93 of the radius (#1172).
  const inside = radius * 0.9

  // 1. Tiered concentric terraced garden beds + central glowing botanical spring pool.
  const tiers = Math.max(2, bio.terraces)
  const tierSides = lod === 0 ? 24 : lod === 1 ? 18 : 12
  for (let t = 0; t < tiers; t++) {
    const frac = 1 - t / (tiers + 0.4)
    const tr = usableR * frac
    const th = 0.45 + t * 0.42
    m.addCylinder('soil', x, y + 0.04, z, tr, tr * 0.96, th, tierSides, false)
    if (lod <= 1) {
      m.addTorusRing('trim', x, y + th, z, tr * 0.98, 0.1, tierSides, lod === 0 ? 6 : 5)
    }
  }
  const crownY = y + 0.45 + (tiers - 1) * 0.42 + 0.06
  m.addCylinder('glow', x, crownY, z, usableR * 0.22, usableR * 0.20, 0.14, lod === 0 ? 18 : 12, false)

  const groundHeightAt = (rDist: number): number => {
    for (let t = tiers - 1; t >= 0; t--) {
      const tr = usableR * (1 - t / (tiers + 0.4))
      if (rDist <= tr * 0.94) return y + 0.45 + t * 0.42
    }
    return y + 0.42
  }

  // 2. Lush arching radial ferns (multi-frond curved rachis with angled pinnae leaflets).
  const fernCount = lod === 0 ? Math.round(bio.ferns * 1.25) : lod === 1 ? bio.ferns : Math.max(4, Math.round(bio.ferns * 0.45))
  const frondsPerFern = lod === 0 ? 7 : lod === 1 ? 6 : 3
  const frondSegs = lod === 0 ? 5 : lod === 1 ? 4 : 2
  for (let f = 0; f < fernCount; f++) {
    const ang = (f / fernCount) * Math.PI * 2 + range(next, -0.22, 0.22)
    const bed = usableR * range(next, 0.28, 0.82)
    const fernScale = range(next, 0.85, 1.45) * Math.min(1.25, radius / 8.5)
    // A big fern stands further in, so that no frond tip, 1.9 m out and 0.93 m up at scale 1, goes through the glass.
    const dist = Math.min(bed, Math.sqrt(inside ** 2 - (0.87 + 0.93 * fernScale) ** 2) - 1.9 * fernScale)
    const fx = x + Math.cos(ang) * dist
    const fz = z + Math.sin(ang) * dist
    const fy = groundHeightAt(dist)
    const baseYaw = range(next, 0, Math.PI * 2)

    for (let k = 0; k < frondsPerFern; k++) {
      const fa = baseYaw + (k / frondsPerFern) * Math.PI * 2 + range(next, -0.18, 0.18)
      const dx = Math.cos(fa), dz = Math.sin(fa)
      const px = -dz, pz = dx
      const frondLen = 1.9 * fernScale
      const archH = 1.45 * fernScale
      for (let s = 0; s < frondSegs; s++) {
        const u0 = s / frondSegs, u1 = (s + 1) / frondSegs
        const r0 = u0 * frondLen, r1 = u1 * frondLen
        const h0 = Math.sin(u0 * Math.PI * 0.78) * archH
        const h1 = Math.sin(u1 * Math.PI * 0.78) * archH
        const w0 = (0.42 * (1 - u0 * 0.75) + 0.08) * fernScale
        const w1 = (0.42 * (1 - u1 * 0.75) + 0.04) * fernScale
        const c0: V3 = [fx + dx * r0, fy + h0, fz + dz * r0]
        const c1: V3 = [fx + dx * r1, fy + h1, fz + dz * r1]
        const l0: V3 = [c0[0] - px * w0, c0[1] - 0.06 * fernScale, c0[2] - pz * w0]
        const rgt0: V3 = [c0[0] + px * w0, c0[1] - 0.06 * fernScale, c0[2] + pz * w0]
        const l1: V3 = [c1[0] - px * w1, c1[1] - 0.05 * fernScale, c1[2] - pz * w1]
        const rgt1: V3 = [c1[0] + px * w1, c1[1] - 0.05 * fernScale, c1[2] + pz * w1]
        m.addQuad('foliage', c0, l0, l1, c1, false)
        m.addQuad('foliage', c0, c1, rgt1, rgt0, false)
      }
    }
  }

  // 3. Sculptural Fibonacci agave & succulent rosettes (fleshy pointed leaves curving outward).
  const goldenAngle = 2.399963229728653
  const succCount = lod === 0 ? Math.round(bio.succulents * 1.2) : lod === 1 ? bio.succulents : Math.max(3, Math.round(bio.succulents * 0.45))
  const leavesPerSucc = lod === 0 ? 13 : lod === 1 ? 11 : 6
  for (let s = 0; s < succCount; s++) {
    const ang = ((s + 0.5) / succCount) * Math.PI * 2 + range(next, -0.25, 0.25)
    const dist = usableR * range(next, 0.22, 0.78)
    const sx = x + Math.cos(ang) * dist
    const sz = z + Math.sin(ang) * dist
    const sy = groundHeightAt(dist)
    const sc = range(next, 0.75, 1.35) * Math.min(1.2, radius / 8.5)
    for (let l = 0; l < leavesPerSucc; l++) {
      const ring = l / leavesPerSucc
      const la = l * goldenAngle + s
      const dx = Math.cos(la), dz = Math.sin(la)
      const px = -dz, pz = dx
      const len = (0.65 + ring * 0.95) * sc
      const tipH = (1.15 - ring * 0.65) * sc
      const midW = (0.20 + ring * 0.10) * sc
      const base: V3 = [sx + dx * 0.08 * sc, sy + 0.05, sz + dz * 0.08 * sc]
      const midL: V3 = [sx + dx * len * 0.52 - px * midW, sy + tipH * 0.58, sz + dz * len * 0.52 - pz * midW]
      const midR: V3 = [sx + dx * len * 0.52 + px * midW, sy + tipH * 0.58, sz + dz * len * 0.52 + pz * midW]
      const midSpine: V3 = [sx + dx * len * 0.48, sy + tipH * 0.68 + 0.08 * sc, sz + dz * len * 0.48]
      const tip: V3 = [sx + dx * len, sy + tipH, sz + dz * len]
      const role: ArchMaterialRole = l < 3 ? 'accent' : 'foliage'
      m.addTri(role, base, midL, midSpine, false)
      m.addTri(role, base, midSpine, midR, false)
      m.addTri(role, midSpine, midL, tip, false)
      m.addTri(role, midSpine, tip, midR, false)
    }
  }

  // 4. Glowing alien botanical blossom & spore stalks reaching gracefully toward the dome zenith (LOD0/LOD1).
  if (lod <= 1) {
    const blossomCount = lod === 0 ? Math.round(bio.blossoms * 1.25) : bio.blossoms
    const petals = lod === 0 ? 6 : 5
    // The ferns and succulents shrink with the glass. So do these, or a small dome wears its flowers on the outside (#1172).
    const small = Math.min(1, radius / 5.8)
    for (let b = 0; b < blossomCount; b++) {
      const ang = (b / blossomCount) * Math.PI * 2 + range(next, -0.3, 0.3)
      const dist = usableR * range(next, 0.14, 0.68)
      const bx = x + Math.cos(ang) * dist
      const bz = z + Math.sin(ang) * dist
      const by = groundHeightAt(dist)
      const tall = small * range(next, 1.8, Math.min(4.8, radius * 0.48))
      const leanX = small * Math.cos(ang + 0.6) * range(next, 0.25, 0.75)
      const leanZ = small * Math.sin(ang + 0.6) * range(next, 0.25, 0.75)
      const petalR = small * range(next, 0.38, 0.65)
      // The petals open a third of their length above the stalk, and stay under the glass too.
      const headroom = Math.sqrt(Math.max(0, inside ** 2 - (Math.hypot(bx + leanX - x, bz + leanZ - z) + petalR) ** 2)) - (by - y) - petalR * 0.32
      const top: V3 = [bx + leanX, by + Math.max(0.3 * small, Math.min(tall, headroom)), bz + leanZ]
      m.addBeam('foliage', [bx, by, bz], top, 0.075, false)
      for (let p = 0; p < petals; p++) {
        const pa = (p / petals) * Math.PI * 2 + b
        const pdx = Math.cos(pa), pdz = Math.sin(pa)
        const ppx = -pdz * petalR * 0.36, ppz = pdx * petalR * 0.36
        const tip: V3 = [top[0] + pdx * petalR, top[1] + petalR * 0.32, top[2] + pdz * petalR]
        const sideL: V3 = [top[0] + pdx * petalR * 0.45 - ppx, top[1] + petalR * 0.12, top[2] + pdz * petalR * 0.45 - ppz]
        const sideR: V3 = [top[0] + pdx * petalR * 0.45 + ppx, top[1] + petalR * 0.12, top[2] + pdz * petalR * 0.45 + ppz]
        m.addTri('blossom', top, sideL, tip, false)
        m.addTri('blossom', top, tip, sideR, false)
      }
      m.addCylinder('glow', top[0], top[1], top[2], 0.16, 0.04, 0.28, 6, false)
    }
  }
}

/**
 * Sutherland-Hodgman clip of a unit-sphere triangle against the horizontal equatorial plane `ny >= 0`,
 * projecting every boundary intersection cleanly onto the exact horizontal equator circle (`ny = 0`,
 * `hypot(nx, nz) = 1`) so odd- and even-frequency geodesic domes alike seal 100% flush to `y = d.y` (#552).
 */
function clipUnitTriangleToHemisphere(a: V3, b: V3, c: V3): V3[] {
  const EPS = 1e-5
  const input: V3[] = [a, b, c]
  const out: V3[] = []
  const snapEq = (vx: number, vz: number): V3 => {
    const h = Math.hypot(vx, vz) || 1
    return [vx / h, 0, vz / h]
  }
  const cleanPt = (p: V3): V3 => (Math.abs(p[1]) <= EPS ? snapEq(p[0], p[2]) : p)
  const inside = (p: V3): boolean => p[1] >= -EPS
  const intersect = (p: V3, q: V3): V3 => {
    const denom = p[1] - q[1]
    const t = Math.abs(denom) > 1e-9 ? p[1] / denom : 0.5
    return snapEq(p[0] + (q[0] - p[0]) * t, p[2] + (q[2] - p[2]) * t)
  }

  for (let i = 0; i < 3; i++) {
    const cur = input[i]
    const prev = input[(i + 2) % 3]
    const curIn = inside(cur)
    const prevIn = inside(prev)
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur))
      out.push(cleanPt(cur))
    } else if (prevIn) {
      out.push(intersect(prev, cur))
    }
  }
  // Remove consecutive duplicate vertices created when an input vertex sits exactly on y = 0.
  const dedup: V3[] = []
  for (let i = 0; i < out.length; i++) {
    const p = out[i]
    const prev = dedup[dedup.length - 1]
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-4) {
      dedup.push(p)
    }
  }
  if (dedup.length > 1) {
    const first = dedup[0], last = dedup[dedup.length - 1]
    if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) <= 1e-4) dedup.pop()
  }
  return dedup
}

/**
 * Emit a true Buckminster Fuller icosahedral geodesic dome (frequency 1, 2, or 3) with exact
 * horizontal equatorial clipping (#552): triangulated faceted crystal glass panels welded flush
 * onto the equatorial ring, deduplicated tubular structural struts, vertex hub medallions,
 * circular retaining foundation ring, and optional living Biosphere interior.
 */
function* emitDome(m: MeshCollector, d: DomeSpec, lod: SpaceBaseLod): Generator<SliceStep, void> {
  const { x, y, z, radius, subdivisions, portalHalfWidth = 0, portalHeight = 0, portalAxes = 4, biosphere } = d
  const rawFreq = subdivisions === 3 ? 3 : subdivisions === 2 ? 2 : 1
  const freq = lod >= 3 ? Math.min(rawFreq, 2) : rawFreq

  const inPortal = (px: number, py: number, pz: number): boolean => {
    if (biosphere || portalHalfWidth <= 0 || portalHeight <= 0 || py > portalHeight) return false
    const onZAxis = Math.abs(px) < portalHalfWidth && Math.abs(pz) > radius * 0.45
    const onXAxis = portalAxes === 4 && Math.abs(pz) < portalHalfWidth && Math.abs(px) > radius * 0.45
    return onZAxis || onXAxis
  }

  const unitPt = (vx: number, vy: number, vz: number): V3 => {
    const l = Math.hypot(vx, vy, vz) || 1
    return [vx / l, vy / l, vz / l]
  }

  // Deduplicated world vertices after exact horizontal clipping at y = d.y.
  const vertMap = new Map<string, number>()
  const verts: V3[] = []
  const getWorldVert = (u: V3): number => {
    const onEq = Math.abs(u[1]) <= 1e-5
    const nx = u[0], ny = onEq ? 0 : u[1], nz = u[2]
    const key = `${Math.round(nx * 4000)},${Math.round(ny * 4000)},${Math.round(nz * 4000)}`
    const existing = vertMap.get(key)
    if (existing !== undefined) return existing
    const idx = verts.length
    verts.push([x + nx * radius, onEq ? y : y + ny * radius, z + nz * radius])
    vertMap.set(key, idx)
    return idx
  }

  const tris: [number, number, number][] = []
  const emitClipped = (ua: V3, ub: V3, uc: V3): void => {
    const poly = clipUnitTriangleToHemisphere(ua, ub, uc)
    if (poly.length < 3) return
    const pushOutwardTri = (p0: V3, p1: V3, p2: V3): void => {
      const i0 = getWorldVert(p0), i1 = getWorldVert(p1), i2 = getWorldVert(p2)
      if (i0 === i1 || i1 === i2 || i2 === i0) return
      const w0 = verts[i0], w1 = verts[i1], w2 = verts[i2]
      const ux = w1[0] - w0[0], uy = w1[1] - w0[1], uz = w1[2] - w0[2]
      const vx = w2[0] - w0[0], vy = w2[1] - w0[1], vz = w2[2] - w0[2]
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      if (Math.hypot(nx, ny, nz) < 1e-5) return
      const cx = (w0[0] + w1[0] + w2[0]) / 3 - x
      const cy = (w0[1] + w1[1] + w2[1]) / 3 - y
      const cz = (w0[2] + w1[2] + w2[2]) / 3 - z
      if (nx * cx + ny * cy + nz * cz < 0) tris.push([i0, i2, i1])
      else tris.push([i0, i1, i2])
    }
    if (poly.length === 3) {
      pushOutwardTri(poly[0], poly[1], poly[2])
    } else if (poly.length === 4) {
      pushOutwardTri(poly[0], poly[1], poly[2])
      pushOutwardTri(poly[0], poly[2], poly[3])
    }
  }

  for (const [ia, ib, ic] of POLAR_ICO.faces) {
    const va = POLAR_ICO.verts[ia], vb = POLAR_ICO.verts[ib], vc = POLAR_ICO.verts[ic]
    const grid: V3[][] = []
    for (let row = 0; row <= freq; row++) {
      const line: V3[] = []
      for (let col = 0; col <= freq - row; col++) {
        const u = row / freq
        const v = col / freq
        const w = 1 - u - v
        line.push(unitPt(
          va[0] * w + vb[0] * u + vc[0] * v,
          va[1] * w + vb[1] * u + vc[1] * v,
          va[2] * w + vb[2] * u + vc[2] * v,
        ))
      }
      grid.push(line)
    }
    for (let row = 0; row < freq; row++) {
      for (let col = 0; col < freq - row; col++) {
        emitClipped(grid[row][col], grid[row + 1][col], grid[row][col + 1])
        if (col + 1 < freq - row) {
          emitClipped(grid[row + 1][col], grid[row + 1][col + 1], grid[row][col + 1])
        }
      }
    }
  }

  const drawnEdges = new Set<string>()
  const drawnHubs = new Set<number>()
  const strutR = Math.max(0.08, radius * (freq === 3 ? 0.011 : 0.014))

  for (const [index, [i0, i1, i2]] of tris.entries()) {
    if (index % 48 === 47) yield
    const p0 = verts[i0], p1 = verts[i1], p2 = verts[i2]
    const cx = (p0[0] + p1[0] + p2[0]) / 3 - x
    const cy = (p0[1] + p1[1] + p2[1]) / 3 - y
    const cz = (p0[2] + p1[2] + p2[2]) / 3 - z
    if (inPortal(cx, cy, cz)) continue

    // Faceted Buckminster glass triangle. In a dome a vehicle can enter it collides from both
    // sides (ColliderMeshData.shell); in a sealed one it stays in the main one-sided collider.
    m.twoSided = d.enterable === true
    m.addTri('glass', p0, p1, p2, true)
    m.twoSided = false

    // Deduplicated tubular Buckminster geodesic struts along every triangle edge (LOD0..LOD2).
    if (lod <= 2) {
      const pairs: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]]
      for (const [a, b] of pairs) {
        const k = a < b ? `${a}:${b}` : `${b}:${a}`
        if (drawnEdges.has(k)) continue
        drawnEdges.add(k)
        m.addBeam('shell', verts[a], verts[b], strutR, false)
      }
    }

    // Geodesic hub connector medallions at vertices (LOD0: octagonal discs; LOD1: crisp boxes).
    if (lod <= 1) {
      for (const vi of [i0, i1, i2]) {
        if (drawnHubs.has(vi)) continue
        drawnHubs.add(vi)
        const v = verts[vi]
        const hubS = strutR * (lod === 0 ? 1.55 : 1.4)
        if (lod === 0) {
          m.addCylinder('trim', v[0], v[1] - hubS * 0.55, v[2], hubS * 1.15, hubS * 1.15, hubS * 1.1, 8, false)
        } else {
          m.addBox('trim', v[0], v[1], v[2], hubS, hubS, hubS, 0, false)
        }
      }
    }
  }

  // Airtight circular retaining foundation ring welded flush around the dome equator at y = d.y (#552).
  const ringSegU = lod === 0 ? 36 : lod === 1 ? 28 : lod === 2 ? 18 : 14
  const ringSegV = lod === 0 ? 8 : lod === 1 ? 6 : 5
  const baseMinorR = Math.max(0.24, radius * 0.028)
  m.addTorusRing('shell', x, y + baseMinorR * 0.35, z, radius, baseMinorR, ringSegU, ringSegV)

  if (d.haloRing && lod <= 2) {
    m.addTorusRing('glow', x, y + baseMinorR * 0.95, z, radius + baseMinorR * 0.55, 0.14, ringSegU, 5)
    m.addTorusRing('glow', x, y + radius * 0.94, z, radius * 0.34, 0.18, lod === 0 ? 22 : 16, 5)
  }

  if (biosphere) {
    yield
    emitBiosphereGarden(m, d, biosphere, lod)
  }
}

function emitSpire(
  m: MeshCollector,
  s: SpireSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const { x, y, z, baseRadius, height, fins, haloRings, leanX = 0, leanZ = 0 } = s
  const shaftSides = lod === 0 ? 14 : lod === 1 ? 10 : lod === 2 ? 8 : 6
  // Anchor ground spire bases deep into terrain so outer spires never float on steep slopes.
  const baseY = s.terrainFooting || y <= 1.5 ? footingBottomY(x, z, y - 5.0, localGroundY) : y - 1.2
  m.addCylinder('shell', x, baseY, z, baseRadius * 1.08, baseRadius * 0.16, y + height * 0.88 - baseY, shaftSides, true, leanX, leanZ)
  m.addCylinder('glow', x + leanX * 0.88, y + height * 0.84, z + leanZ * 0.88, baseRadius * 0.32, 0.05, height * 0.18, Math.max(6, shaftSides - 2), false, leanX * 0.12, leanZ * 0.12)

  if (lod <= 2) {
    for (let i = 0; i < fins; i++) {
      const a = (i / fins) * Math.PI * 2
      const ca = Math.cos(a), sa = Math.sin(a)
      const finR = baseRadius * 1.48
      const finH = height * 0.72
      const bIn: V3 = [x + ca * baseRadius * 0.6, y, z + sa * baseRadius * 0.6]
      const bOut: V3 = [x + ca * finR, y, z + sa * finR]
      const midOut: V3 = [x + leanX * 0.45 + ca * (finR * 0.82), y + finH * 0.45, z + leanZ * 0.45 + sa * (finR * 0.82)]
      const tip: V3 = [x + leanX * 0.75 + ca * baseRadius * 0.35, y + finH, z + leanZ * 0.75 + sa * baseRadius * 0.35]
      const px = -sa * 0.22, pz = ca * 0.22
      const off = (p: V3, sgn: number): V3 => [p[0] + px * sgn, p[1], p[2] + pz * sgn]
      m.addQuad('accent', off(bIn, 1), off(bOut, 1), off(midOut, 1), off(tip, 1), false)
      m.addQuad('accent', off(bOut, -1), off(bIn, -1), off(tip, -1), off(midOut, -1), false)
      if (lod <= 1) {
        m.addQuad('glow', off(bOut, -1), off(midOut, -1), off(midOut, 1), off(bOut, 1), false)
        m.addQuad('glow', off(midOut, -1), off(tip, -1), off(tip, 1), off(midOut, 1), false)
      }
    }
  }

  if (lod <= 2) {
    const ringSegs = lod === 0 ? 22 : lod === 1 ? 16 : 10
    for (let i = 0; i < haloRings; i++) {
      const t = 0.28 + (i / Math.max(1, haloRings)) * 0.56
      const ringR = baseRadius * (1.55 - t * 0.65)
      m.addTorusRing('glow', x + leanX * t, y + height * t, z + leanZ * t, ringR, 0.18, ringSegs, 5)
    }
  }
}

function emitSweepingArch(
  m: MeshCollector,
  a: SweepingArchSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const { x, y, z, yaw, halfSpan, height, thickness, sweep, glowSpine } = a
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const segs = lod === 0 ? a.arcSegments ?? 24 : lod === 1 ? 18 : lod === 2 ? 12 : 8
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs
    const ang0 = Math.PI * (1 - t0), ang1 = Math.PI * (1 - t1)
    const archPt = (ang: number, radOff: number, zOff: number): V3 => {
      const crown = Math.sin(ang)
      const lx = Math.cos(ang) * (halfSpan + radOff)
      const ly = crown * (height + radOff)
      const lz = crown * crown * sweep + zOff
      return pt(lx, ly, lz)
    }
    const hz = thickness * 0.55
    const iF0 = archPt(ang0, 0, hz), iF1 = archPt(ang1, 0, hz)
    const iB0 = archPt(ang0, 0, -hz), iB1 = archPt(ang1, 0, -hz)
    const oF0 = archPt(ang0, thickness, hz * 0.72), oF1 = archPt(ang1, thickness, hz * 0.72)
    const oB0 = archPt(ang0, thickness, -hz * 0.72), oB1 = archPt(ang1, thickness, -hz * 0.72)
    m.solid(() => {
      m.addQuad('shell', iF0, oF0, oF1, iF1, true)
      m.addQuad('shell', oB0, iB0, iB1, oB1, true)
      m.addQuad('shell', iB0, iF0, iF1, iB1, true)
      m.addQuad(glowSpine ? 'glow' : 'accent', oF0, oB0, oB1, oF1, true)
    })
  }
  // Anchor freestanding sweeping arch piers into terrain, including gateways uphill of the base.
  if (a.terrainFooting || y <= 1.5) {
    const hz = thickness * 0.55
    for (const side of [-1, 1]) {
      const [fx, , fz] = pt(side * (halfSpan + thickness * 0.5), 0, 0)
      const footBot = footingBottomY(fx, fz, y - 3.5, localGroundY)
      const footH = y - footBot
      if (footH > 0.1) {
        m.addBox('shell', fx, footBot + footH * 0.5, fz, thickness * 0.5, footH * 0.5, hz, yaw, true)
      }
    }
  }
}

/** Smooth cubic Hermite segment evaluation for classical Arabian Nights bulbous onion dome curves. */
function hermite1D(p0: number, m0: number, p1: number, m1: number, u: number): number {
  const u2 = u * u, u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1
}

/**
 * Evaluate classical Persian/Mughal bulbous onion dome radius factor at normalized height `t` in [0, 1].
 * Swells cleanly beyond base drum radius (`swell` ~ 1.18) around t=0.28, passes through a graceful
 * reverse-curve inflection around t=0.64, and sweeps upward into a crisp pointed lotus tip at t=1.
 */
export function onionDomeProfile(t: number, swell = 1.18): number {
  const clamped = Math.max(0, Math.min(1, t))
  if (clamped <= 0.28) {
    const u = clamped / 0.28
    return hermite1D(0.93, 0.42, swell, 0.0, u)
  }
  if (clamped <= 0.64) {
    const u = (clamped - 0.28) / 0.36
    return hermite1D(swell, 0.0, 0.56, -0.74, u)
  }
  const u = (clamped - 0.64) / 0.36
  return Math.max(0, hermite1D(0.56, -0.74, 0.0, -0.14, u))
}

/**
 * Emit a procedural 8-fold or 12-fold Islamic `girih` geometric star filigree rosette (#546, #552).
 * Horizontal floor rosettes inside onion domes emit smooth drivable upward-wound colliders plus
 * sloped perimeter skirts so vehicles drive right over the raised dais around the central glow pool.
 */
function emitGirihRosette(m: MeshCollector, g: GirihRosetteSpec, lod: SpaceBaseLod): void {
  const { x, y, z, radius, points, orientation, yaw = 0, glowCenter = true } = g
  const isHoriz = orientation === 'horizontal'
  if (!isHoriz && lod >= 2) return
  if (isHoriz && lod >= 3) return
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const toLocal = (u: number, v: number, depth: number): V3 =>
    isHoriz ? pt(u, depth, v) : pt(u, v, depth)

  const n = points
  const innerR = radius * 0.34
  const midR = radius * 0.68
  const outerR = radius * 0.94
  const rimR = radius
  const skirtR = radius + 0.55
  // Keep horizontal floor dais relief gently drivable (~0.32 m peak) while vertical wall relief stays crisp.
  const relief = isHoriz ? Math.min(0.24, Math.max(0.06, radius * 0.028)) : Math.max(0.08, radius * 0.07)

  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2
    const aMid = ((i + 0.5) / n) * Math.PI * 2
    const a1 = ((i + 1) / n) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0)
    const cm = Math.cos(aMid), sm = Math.sin(aMid)
    const c1 = Math.cos(a1), s1 = Math.sin(a1)

    const center = toLocal(0, 0, relief * 1.4)
    const pIn0 = toLocal(c0 * innerR, s0 * innerR, relief * 0.95)
    const pIn1 = toLocal(c1 * innerR, s1 * innerR, relief * 0.95)
    const pMid = toLocal(cm * midR, sm * midR, relief * 1.15)
    const pOut = toLocal(c0 * outerR, s0 * outerR, relief * 1.0)
    const pRim0 = toLocal(c0 * rimR, s0 * rimR, relief * 0.55)
    const pRimM = toLocal(cm * rimR, sm * rimR, relief * 0.55)
    const pRim1 = toLocal(c1 * rimR, s1 * rimR, relief * 0.55)

    if (isHoriz) {
      // Strictly upward-wound (+Y normal) collidable raised floor dais around the glowing central pool (#552).
      m.addTri(glowCenter ? 'glow' : 'accent', center, pIn1, pIn0, true)
      m.addTri('accent', pIn0, pIn1, pMid, true)
      m.addTri('trim', pIn0, pMid, pOut, true)
      m.addTri('trim', pMid, pRimM, pOut, true)
      m.addTri('accent', pOut, pRimM, pRim0, true)
      m.addTri('accent', pMid, pRim1, pRimM, true)
      m.addTri('trim', pIn1, pRim1, pMid, true)
      // Gentle drivable bevel skirt from deck level up onto the raised star rim.
      const gRim0 = toLocal(c0 * skirtR, s0 * skirtR, -0.02)
      const gRimM = toLocal(cm * skirtR, sm * skirtR, -0.02)
      const gRim1 = toLocal(c1 * skirtR, s1 * skirtR, -0.02)
      m.addQuad('accent', pRim0, pRimM, gRimM, gRim0, true)
      m.addQuad('accent', pRimM, pRim1, gRim1, gRimM, true)
    } else {
      // Vertical wall relief medallion (outward +Z face, non-colliding).
      m.addTri(glowCenter ? 'glow' : 'accent', center, pIn0, pIn1, false)
      m.addTri('accent', pIn0, pMid, pIn1, false)
      m.addTri('trim', pIn0, pOut, pMid, false)
      m.addTri('trim', pMid, pOut, pRimM, false)
      m.addQuad('accent', pRim0, pRimM, pRim1, pMid, false)
    }
  }
}

/**
 * Emit a classical ribbed Arabian Nights bulbous onion dome with fenestrated clerestory drum,
 * sculpted vertical ribs, upturned lotus cap, golden alam finial, and optional drive-through portals (#546).
 */
function emitOnionDome(m: MeshCollector, d: OnionDomeSpec, lod: SpaceBaseLod): void {
  const {
    x, y, z, yaw = 0, radius, domeHeight, drumHeight, ribs,
    swell = 1.18, finialHeight = radius * 0.52,
    domeRole = 'shell', ribRole = 'accent',
    portalHalfWidth = 0, portalHeight = 0, portalAxes = 4,
    glowClerestory = true,
  } = d
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const rotPt = (lx: number, py: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY,
    py,
    z - lx * sinY + lz * cosY,
  ]

  const drumSides = lod === 0 ? Math.max(16, Math.round(ribs * 1.25)) : lod === 1 ? Math.max(12, ribs) : lod === 2 ? Math.max(10, Math.round(ribs * 0.7)) : 8
  const yDrumTop = y + drumHeight

  // 1. Fenestrated octagonal/polygonal drum supporting the onion dome (with optional drive-through portals).
  const inPortal = (ax: number, az: number): boolean => {
    if (portalHalfWidth <= 0 || portalHeight <= 0) return false
    const onZ = Math.abs(ax) < portalHalfWidth && Math.abs(az) > radius * 0.45
    const onX = portalAxes === 4 && Math.abs(az) < portalHalfWidth && Math.abs(ax) > radius * 0.45
    return onZ || onX
  }

  for (let i = 0; i < drumSides; i++) {
    const a0 = (i / drumSides) * Math.PI * 2
    const a1 = ((i + 1) / drumSides) * Math.PI * 2
    const aMid = (a0 + a1) * 0.5
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const mx = Math.cos(aMid) * radius, mz = Math.sin(aMid) * radius
    const portalHere = inPortal(mx, mz)
    const wallStartY = portalHere ? Math.min(yDrumTop - 0.8, y + portalHeight) : y - 0.5
    const rOut = radius
    const rIn = radius * 0.88

    if (yDrumTop - wallStartY > 0.25) {
      const oB0 = rotPt(c0 * rOut, wallStartY, s0 * rOut)
      const oB1 = rotPt(c1 * rOut, wallStartY, s1 * rOut)
      const oT0 = rotPt(c0 * rOut, yDrumTop, s0 * rOut)
      const oT1 = rotPt(c1 * rOut, yDrumTop, s1 * rOut)
      m.addQuad('shell', oB0, oT0, oT1, oB1, true)
      if (lod <= 2) {
        const iB0 = rotPt(c0 * rIn, wallStartY, s0 * rIn)
        const iB1 = rotPt(c1 * rIn, wallStartY, s1 * rIn)
        const iT0 = rotPt(c0 * rIn, yDrumTop, s0 * rIn)
        const iT1 = rotPt(c1 * rIn, yDrumTop, s1 * rIn)
        m.addQuad('shell', iB1, iT1, iT0, iB0, true)
        if (portalHere) {
          m.addQuad('accent', oB0, oB1, iB1, iB0, true)
        }
      }
    }

    // Glowing clerestory lancet window alcoves encircling the upper drum collar (LOD0..LOD2).
    if (glowClerestory && drumHeight >= 3.2 && lod <= 2) {
      const winBot = yDrumTop - Math.min(2.6, drumHeight * 0.46)
      const winTop = yDrumTop - 0.55
      const wa0 = a0 + (a1 - a0) * 0.24
      const wa1 = a0 + (a1 - a0) * 0.76
      const wr = radius + 0.08
      const wb0 = rotPt(Math.cos(wa0) * wr, winBot, Math.sin(wa0) * wr)
      const wb1 = rotPt(Math.cos(wa1) * wr, winBot, Math.sin(wa1) * wr)
      const wt0 = rotPt(Math.cos(wa0) * wr, winTop - 0.35, Math.sin(wa0) * wr)
      const wt1 = rotPt(Math.cos(wa1) * wr, winTop - 0.35, Math.sin(wa1) * wr)
      const wPeak = rotPt(Math.cos(aMid) * (wr + 0.04), winTop, Math.sin(aMid) * (wr + 0.04))
      m.addQuad('glow', wb0, wt0, wt1, wb1, false)
      m.addTri('glow', wt0, wPeak, wt1, false)
    }
  }

  // Carved golden drum cornice + glowing turquoise/amber collar ring below the bulbous swell
  if (lod <= 2) {
    m.addTorusRing('accent', x, yDrumTop - 0.12, z, radius + 0.22, 0.28, drumSides, lod === 0 ? 8 : 6)
    m.addTorusRing('glow', x, yDrumTop + 0.14, z, radius * 0.96, 0.15, drumSides, 5)
  }

  // 2. Sculpted ribbed bulbous onion dome body (C1 double-curved profile).
  const latSteps = lod === 0 ? 22 : lod === 1 ? 16 : lod === 2 ? 10 : 7
  const lonSteps = lod === 0 ? Math.max(24, ribs * 2) : lod === 1 ? Math.max(16, ribs * 2) : lod === 2 ? Math.max(12, ribs) : 10
  const ribAmp = radius * 0.048

  for (let il = 0; il < latSteps; il++) {
    const t0 = il / latSteps
    const t1 = (il + 1) / latSteps
    const p0 = onionDomeProfile(t0, swell)
    const p1 = onionDomeProfile(t1, swell)
    const y0 = yDrumTop + t0 * domeHeight
    const y1 = yDrumTop + t1 * domeHeight
    const flute0 = Math.sin(t0 * Math.PI)
    const flute1 = Math.sin(t1 * Math.PI)

    for (let j = 0; j < lonSteps; j++) {
      const a0 = (j / lonSteps) * Math.PI * 2
      const a1 = ((j + 1) / lonSteps) * Math.PI * 2
      const isRib0 = j % 2 === 0
      const isRib1 = (j + 1) % 2 === 0
      const r00 = radius * p0 + (isRib0 ? ribAmp * flute0 : 0)
      const r10 = radius * p0 + (isRib1 ? ribAmp * flute0 : 0)
      const r01 = radius * p1 + (isRib0 ? ribAmp * flute1 : 0)
      const r11 = radius * p1 + (isRib1 ? ribAmp * flute1 : 0)

      const v00: V3 = [x + Math.cos(a0) * r00, y0, z + Math.sin(a0) * r00]
      const v10: V3 = [x + Math.cos(a1) * r10, y0, z + Math.sin(a1) * r10]
      const v01: V3 = [x + Math.cos(a0) * r01, y1, z + Math.sin(a0) * r01]
      const v11: V3 = [x + Math.cos(a1) * r11, y1, z + Math.sin(a1) * r11]

      const role: ArchMaterialRole = il === latSteps - 1
        ? 'accent'
        : isRib0 && (j % 4 === 0)
          ? ribRole
          : domeRole
      if (il < latSteps - 1) {
        m.addQuad(role, v00, v01, v11, v10, il < Math.ceil(latSteps * 0.65))
      } else {
        const apex: V3 = [x, yDrumTop + domeHeight, z]
        m.addTri('accent', v00, apex, v10, false)
      }

      // Raised slender metallic/golden rib spine along every major flute crest (LOD0/LOD1).
      if (lod <= 1 && isRib0 && j % 2 === 0 && il < latSteps - 1) {
        const lift = Math.max(0.06, radius * 0.011)
        const s0: V3 = [x + Math.cos(a0) * (r00 + lift), y0, z + Math.sin(a0) * (r00 + lift)]
        const s1: V3 = [x + Math.cos(a0) * (r01 + lift), y1, z + Math.sin(a0) * (r01 + lift)]
        m.addBeam(ribRole, s0, s1, Math.max(0.055, radius * 0.0085), false)
      }
    }
  }

  // 3. Upturned golden lotus crown & traditional Islamic graduated-orb `alam` finial spire + sci-fi halo.
  const apexY = yDrumTop + domeHeight
  const fh = Math.max(2.6, finialHeight)
  const finSides = lod === 0 ? 12 : lod === 1 ? 8 : 6
  m.addCylinder('accent', x, apexY - 0.3, z, radius * 0.14, radius * 0.04, 0.85, finSides, false)
  m.addCylinder('accent', x, apexY + 0.3, z, 0.22, 0.05, fh, finSides, false)
  if (lod <= 1) {
    for (const [frac, orbR] of [[0.22, 0.56], [0.46, 0.42], [0.68, 0.28]] as const) {
      const oy = apexY + fh * frac
      m.addCylinder('accent', x, oy - orbR * 0.6, z, orbR * 0.55, orbR, orbR * 0.6, finSides, false)
      m.addCylinder('accent', x, oy, z, orbR, orbR * 0.4, orbR * 0.65, finSides, false)
    }
  }
  if (lod <= 2) {
    m.addTorusRing('glow', x, apexY + fh * 0.82, z, Math.max(0.7, radius * 0.09), 0.11, lod === 0 ? 18 : 14, 5)
  }
  m.addCylinder('glow', x, apexY + fh * 0.84, z, 0.16, 0.02, fh * 0.22, 6, false)
}

/**
 * Emit a monumental pointed ogee / horseshoe drive-through arch with rectangular pishtaq frame,
 * recessed turquoise spandrels, procedural girih star rosettes, and suspended twilight lantern (#546).
 */
function emitOgeeArch(
  m: MeshCollector,
  a: OgeeArchSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const { x, y, z, yaw, halfSpan, height, depth, frameWidth, pishtaq = true, lantern = true, horseshoe = false } = a
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]

  const halfD = depth * 0.5
  const outerHalfW = halfSpan + frameWidth
  const topY = height + (pishtaq ? frameWidth * 1.05 : frameWidth * 0.55)
  const springY = height * 0.50

  const curveSteps = lod === 0 ? 18 : lod === 1 ? 12 : lod === 2 ? 8 : 5
  const archHalf = (u: number): [number, number] => {
    const baseArcX = Math.cos(u * Math.PI * 0.5) * halfSpan
    const ogeePinch = Math.sin(u * Math.PI) * (u > 0.52 ? -0.14 * halfSpan * ((u - 0.52) / 0.48) : (horseshoe ? 0.07 * halfSpan : 0.02 * halfSpan))
    const rx = Math.max(0, baseArcX + ogeePinch)
    const ry = springY + (height - springY) * (Math.sin(u * Math.PI * 0.5) * 0.72 + u * 0.28)
    return [rx, ry]
  }

  for (const side of [-1, 1]) {
    const pierCenterX = side * (halfSpan + frameWidth * 0.5)
    const [fx, , fz] = pt(pierCenterX, 0, 0)
    const pierBot = a.terrainFooting || y <= 1.5 ? footingBottomY(fx, fz, y - 1.5, localGroundY) : y - 1.5
    const pierTop = y + springY
    const pierH = Math.max(0.2, pierTop - pierBot)
    m.addBox('shell', fx, pierBot + pierH * 0.5, fz, frameWidth * 0.5, pierH * 0.5, halfD, yaw, true)
    if (lod <= 1) {
      for (const faceZ of [-1, 1]) {
        const [cx, , cz] = pt(side * (halfSpan + 0.18), 0, faceZ * (halfD + 0.12))
        m.addCylinder('accent', cx, y, cz, 0.22, 0.20, springY, lod === 0 ? 12 : 8, false)
      }
    }
  }

  // Without a frame round it the ring stands on its piers and its halves meet over the crown. They used to stop short
  // of each other there and start above the piers, which left a notch and two holes (#1461).
  const rim = (rx: number, ry: number, u: number): [number, number] => pishtaq ? [outerHalfW, topY]
    : [rx + frameWidth * 0.85 * Math.cos(u * Math.PI * 0.5), ry + frameWidth * 0.75 * Math.sin(u * Math.PI * 0.5)]

  for (const side of [-1, 1]) {
    for (let i = 0; i < curveSteps; i++) {
      const u0 = i / curveSteps, u1 = (i + 1) / curveSteps
      const [x0, y0] = archHalf(u0)
      const [x1, y1] = archHalf(u1)
      const ix0 = side * x0, ix1 = side * x1
      const [rx0, oy0] = rim(x0, y0, u0), [rx1, oy1] = rim(x1, y1, u1)
      const ox0 = side * rx0, ox1 = side * rx1

      if (side === 1) {
        m.addQuad('shell', pt(ix0, y0, -halfD), pt(ix0, y0, halfD), pt(ix1, y1, halfD), pt(ix1, y1, -halfD), true)
      } else {
        m.addQuad('shell', pt(ix0, y0, halfD), pt(ix0, y0, -halfD), pt(ix1, y1, -halfD), pt(ix1, y1, halfD), true)
      }

      const spandrelRole: ArchMaterialRole = pishtaq ? 'trim' : 'shell'
      const fz = halfD * 0.88
      const sx0 = pishtaq ? ix0 : ox0
      const sx1 = pishtaq ? ix1 : ox1
      if (side === 1) {
        m.addQuad(spandrelRole, pt(ix0, y0, fz), pt(sx0, oy0, fz), pt(sx1, oy1, fz), pt(ix1, y1, fz), false)
        m.addQuad(spandrelRole, pt(sx0, oy0, -fz), pt(ix0, y0, -fz), pt(ix1, y1, -fz), pt(sx1, oy1, -fz), false)
      } else {
        m.addQuad(spandrelRole, pt(sx0, oy0, fz), pt(ix0, y0, fz), pt(ix1, y1, fz), pt(sx1, oy1, fz), false)
        m.addQuad(spandrelRole, pt(ix0, y0, -fz), pt(sx0, oy0, -fz), pt(sx1, oy1, -fz), pt(ix1, y1, -fz), false)
      }
      if (!pishtaq) m.addQuad('shell', pt(ox0, oy0, side * fz), pt(ox0, oy0, -side * fz), pt(ox1, oy1, -side * fz), pt(ox1, oy1, side * fz), false)

      if (lod <= 1) {
        for (const faceZ of [-1, 1]) {
          m.addBeam('accent', pt(ix0, y0, faceZ * (halfD + 0.04)), pt(ix1, y1, faceZ * (halfD + 0.04)), 0.14, false)
          m.addBeam('glow', pt(ix0, y0, faceZ * (halfD - 0.12)), pt(ix1, y1, faceZ * (halfD - 0.12)), 0.06, false)
        }
      }
    }
    if (pishtaq) {
      const fz = halfD * 0.88
      const innerX = side * halfSpan
      const outerX = side * outerHalfW
      if (side === 1) {
        m.addQuad('trim', pt(innerX, springY, fz), pt(outerX, springY, fz), pt(outerX, topY, fz), pt(innerX, topY, fz), false)
        m.addQuad('trim', pt(outerX, springY, -fz), pt(innerX, springY, -fz), pt(innerX, topY, -fz), pt(outerX, topY, -fz), false)
      } else {
        m.addQuad('trim', pt(outerX, springY, fz), pt(innerX, springY, fz), pt(innerX, topY, fz), pt(outerX, topY, fz), false)
        m.addQuad('trim', pt(innerX, springY, -fz), pt(outerX, springY, -fz), pt(outerX, topY, -fz), pt(innerX, topY, -fz), false)
      }
    }
  }

  if (pishtaq) {
    const [tx, ty, tz] = pt(0, topY + 0.45, 0)
    m.addBox('shell', tx, ty, tz, outerHalfW + 0.55, 0.55, halfD + 0.25, yaw, true)
    const [gx, gy, gz] = pt(0, topY + 1.05, 0)
    m.addBox('accent', gx, gy, gz, outerHalfW + 0.72, 0.18, halfD + 0.34, yaw, false)
    for (const side of [-1, 1]) {
      const [px, py, pz] = pt(side * (outerHalfW - 0.35), (topY + springY) * 0.5, 0)
      m.addBox('shell', px, py, pz, 0.45, (topY - springY) * 0.5, halfD + 0.12, yaw, true)
      if (lod <= 1) {
        const rosR = Math.min(frameWidth * 0.62, (topY - springY) * 0.28)
        if (rosR >= 0.7) {
          for (const faceZ of [-1, 1]) {
            const [rx, ry, rz] = pt(side * (halfSpan + frameWidth * 0.18), height - rosR * 0.45, faceZ * (halfD * 0.92))
            emitGirihRosette(m, {
              kind: 'girih-rosette',
              x: rx, y: ry, z: rz,
              radius: rosR,
              points: 8,
              orientation: 'vertical',
              yaw: yaw + (faceZ < 0 ? Math.PI : 0),
              glowCenter: true,
            }, lod)
          }
        }
      }
    }
  }

  if (lantern && height >= 6.0 && lod <= 1) {
    const [lx, , lz] = pt(0, 0, 0)
    const chainTop = y + height - 0.1
    const lanternY = y + height - 1.35
    m.addBeam('accent', [lx, chainTop, lz], [lx, lanternY + 0.45, lz], 0.04, false)
    m.addCylinder('accent', lx, lanternY + 0.35, lz, 0.38, 0.06, 0.35, 6, false)
    m.addCylinder('glow', lx, lanternY - 0.28, lz, 0.30, 0.34, 0.64, 6, false)
    m.addCylinder('accent', lx, lanternY - 0.58, lz, 0.05, 0.30, 0.30, 6, false)
  }
}

/**
 * Emit a slender fluted futuristic Arabian Nights minaret sky-spire with cantilevered
 * muqarnas balconies, open lantern pavilion, miniature ribbed onion cupola & glowing beacon rings (#546).
 */
function emitMinaret(
  m: MeshCollector,
  s: MinaretSpireSpec,
  lod: SpaceBaseLod,
  localGroundY?: (lx: number, lz: number) => number,
): void {
  const { x, y, z, baseRadius, height, flutes, balconies, haloRings, finialHeight = height * 0.16 } = s

  const plinthH = Math.min(6.0, height * 0.14)
  const baseY = s.terrainFooting || y <= 1.5 ? footingBottomY(x, z, y - 5.5, localGroundY) : y - 1.5
  m.addCylinder('shell', x, baseY, z, baseRadius * 1.48, baseRadius * 1.28, y + plinthH - baseY, lod <= 1 ? 8 : 6, true)
  if (lod <= 2) {
    m.addTorusRing('accent', x, y + plinthH, z, baseRadius * 1.30, 0.22, lod === 0 ? 12 : 8, 5)
  }

  const shaftStart = y + plinthH
  const pavilionH = Math.max(4.2, height * 0.11)
  const shaftH = height - plinthH - pavilionH
  const topR = baseRadius * 0.58
  const sides = lod === 0 ? Math.max(14, Math.round(flutes * 1.3)) : lod === 1 ? Math.max(10, flutes) : lod === 2 ? 8 : 6
  const shaftSegs = lod === 0 ? 8 : lod === 1 ? 6 : lod === 2 ? 3 : 2
  for (let seg = 0; seg < shaftSegs; seg++) {
    const t0 = seg / shaftSegs, t1 = (seg + 1) / shaftSegs
    const y0 = shaftStart + t0 * shaftH, y1 = shaftStart + t1 * shaftH
    const r0 = baseRadius + (topR - baseRadius) * t0
    const r1 = baseRadius + (topR - baseRadius) * t1
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2
      const a1 = ((i + 1) / sides) * Math.PI * 2
      const f0 = lod <= 1 && i % 2 === 0 ? 1.04 : 0.98
      const f1 = lod <= 1 && (i + 1) % 2 === 0 ? 1.04 : 0.98
      const b0: V3 = [x + Math.cos(a0) * r0 * f0, y0, z + Math.sin(a0) * r0 * f0]
      const b1: V3 = [x + Math.cos(a1) * r0 * f1, y0, z + Math.sin(a1) * r0 * f1]
      const u0: V3 = [x + Math.cos(a0) * r1 * f0, y1, z + Math.sin(a0) * r1 * f0]
      const u1: V3 = [x + Math.cos(a1) * r1 * f1, y1, z + Math.sin(a1) * r1 * f1]
      m.addQuad(i % 4 === 0 ? 'trim' : 'shell', b0, u0, u1, b1, seg < 2)
    }
  }

  if (lod <= 2) {
    const balcSides = lod === 0 ? 14 : lod === 1 ? 10 : 8
    for (let b = 0; b < balconies; b++) {
      const frac = 0.44 + (b / Math.max(1, balconies)) * 0.46
      const by = shaftStart + shaftH * frac
      const sr = baseRadius + (topR - baseRadius) * frac
      const balcR = sr * 1.62
      m.addCylinder('trim', x, by - 1.15, z, sr * 1.02, balcR, 1.15, balcSides, false)
      if (lod <= 1) m.addTorusRing('glow', x, by - 0.15, z, balcR + 0.08, 0.14, balcSides, 5)
      m.addCylinder('accent', x, by, z, balcR, balcR * 1.02, 0.95, balcSides, false)
    }
  }

  const pavY = shaftStart + shaftH
  const pavR = topR * 1.28
  if (lod <= 2) {
    m.addCylinder('accent', x, pavY - 0.35, z, pavR * 1.15, pavR * 1.15, 0.35, 8, false)
    if (lod <= 1) {
      const cols = lod === 0 ? 10 : 8
      for (let i = 0; i < cols; i++) {
        const a = (i / cols) * Math.PI * 2
        m.addCylinder('shell', x + Math.cos(a) * (pavR * 0.88), pavY, z + Math.sin(a) * (pavR * 0.88), 0.15, 0.13, pavilionH, 6, false)
      }
    }
  }
  m.addCylinder('glow', x, pavY + 0.35, z, pavR * 0.48, pavR * 0.42, pavilionH - 0.7, lod <= 1 ? 10 : 6, false)

  emitOnionDome(m, {
    kind: 'onion-dome',
    x, y: pavY + pavilionH, z,
    radius: pavR * 1.02,
    domeHeight: pavR * 2.1,
    drumHeight: 0.75,
    ribs: 12,
    swell: 1.20,
    finialHeight,
    domeRole: 'trim',
    ribRole: 'accent',
    glowClerestory: false,
  }, lod)

  if (lod <= 2) {
    for (let h = 0; h < haloRings; h++) {
      const hf = 0.58 + (h / Math.max(1, haloRings)) * 0.38
      const hr = (baseRadius + (topR - baseRadius) * hf) * 1.95
      m.addTorusRing('glow', x, shaftStart + shaftH * hf, z, hr, 0.14, lod === 0 ? 18 : 14, 5)
    }
  }
}

/**
 * Emit a reflective geometric octagonal/dodecagonal desert oasis court basin (#546, #552, #542).
 * Uses a gentle drivable 0.18 m coping rim with smooth outer and inner bevels so wheeled craft
 * can roll cleanly into and out of the shallow turquoise basin without trapping on a vertical wall.
 */
function emitOasisPool(m: MeshCollector, p: OasisPoolSpec, lod: SpaceBaseLod): void {
  const { x, y, z, radius, fountain = true } = p
  const sides = lod <= 1 ? p.sides : lod === 2 ? p.sides : Math.max(8, Math.round(p.sides * 0.75))
  const yFloor = y - 0.06
  const yWater = y + 0.06
  const yRim = y + 0.18
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2
    const a1 = ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const rFloor = radius * 0.85
    const rIn = radius * 0.93
    const rOut = radius
    const inB0: V3 = [x + c0 * rFloor, yFloor, z + s0 * rFloor]
    const inB1: V3 = [x + c1 * rFloor, yFloor, z + s1 * rFloor]
    const inT0: V3 = [x + c0 * rIn, yRim, z + s0 * rIn]
    const inT1: V3 = [x + c1 * rIn, yRim, z + s1 * rIn]
    const outT0: V3 = [x + c0 * rOut, yRim, z + s0 * rOut]
    const outT1: V3 = [x + c1 * rOut, yRim, z + s1 * rOut]
    const outB0: V3 = [x + c0 * (rOut + 1.2), y - 0.04, z + s0 * (rOut + 1.2)]
    const outB1: V3 = [x + c1 * (rOut + 1.2), y - 0.04, z + s1 * (rOut + 1.2)]
    // Upward-wound (+Y normal) coping rim top, gentle outer ramp (~10 deg), and sloped inner basin edge.
    m.addQuad('accent', inT0, inT1, outT1, outT0, true)
    m.addQuad('shell', outB0, outT0, outT1, outB1, true)
    m.addQuad('trim', inB1, inT1, inT0, inB0, true)
    // Submerged turquoise mosaic bed (+Y normal, collidable) + crystal reflective water sheet.
    m.addTri('trim', [x, yFloor, z], inB1, inB0, true)
    m.addTri('glass', [x, yWater, z], [x + c1 * rIn, yWater, z + s1 * rIn], [x + c0 * rIn, yWater, z + s0 * rIn], false)
  }
  if (lod <= 2) {
    m.addTorusRing('glow', x, yWater + 0.04, z, radius * 0.89, 0.07, sides, 5)
  }
  if (fountain && lod <= 2) {
    const fSides = lod === 0 ? 12 : 8
    m.addCylinder('shell', x, yFloor, z, radius * 0.16, radius * 0.12, 0.9, fSides, true)
    m.addCylinder('accent', x, yFloor + 0.9, z, radius * 0.20, radius * 0.15, 0.26, fSides, false)
    m.addCylinder('glow', x, yFloor + 1.1, z, 0.32, 0.08, 1.8, fSides, false)
  }
}

type LocalGround = (x: number, z: number) => number

/** Optional detailing stays in the caller's bundle and uses the same material batches. */
export type BaseDetail = (mesh: Pick<MeshCollector, 'addTri' | 'addQuad' | 'addBeam' | 'addTorusRing' | 'addCylinder' | 'addRoad' | 'buildCollider'>,
  plan: SpaceBasePlan, lod: SpaceBaseLod) => void

/** Only the full geometry builder can add walking surfaces and solid walls. */
export type SolidDetail = (mesh: Parameters<BaseDetail>[0] & Pick<MeshCollector, 'addBox' | 'solid' | 'buildCollider' | 'addFloorCollider'>,
  plan: SpaceBasePlan, lod: SpaceBaseLod) => void | Generator<SliceStep, void>

const baseSupports = new WeakMap<SpaceBasePlan, { ground?: LocalGround; choices: readonly number[] }>()

/**
 * Build visual meshes, biosphere anchors, and (optionally) Rapier collider triangles from a
 * `SpaceBasePlan` at the requested LOD (`0` Hero Close-Up, `1` Standard, `2` Mid, `3` Horizon).
 */
export function buildSpaceBaseGeometry(
  plan: SpaceBasePlan,
  lod: SpaceBaseLod = 1,
  buildCollider = true,
  localGroundY?: (lx: number, lz: number) => number,
  detail?: BaseDetail,
): BuiltSpaceBase {
  return drain(spaceBaseGeometrySteps(plan, lod, buildCollider, localGroundY, detail))
}

/** `buildSpaceBaseGeometry`, a pass at a time (#866). */
export function* spaceBaseGeometrySteps(
  plan: SpaceBasePlan,
  lod: SpaceBaseLod = 1,
  buildCollider = true,
  localGroundY?: (lx: number, lz: number) => number,
  detail?: SolidDetail,
): Generator<SliceStep, BuiltSpaceBase> {
  const hasSupports = plan.primitives.some(p =>
    p.kind === 'overpass' || (p.kind === 'ramp' && (p.supportEvery ?? 4) > 0) ||
    (p.kind === 'deck' && (p.columns ?? 0) > 0) || (p.kind === 'skybridge' && (p.pylons ?? 0) > 0),
  )
  const cached = baseSupports.get(plan)
  let choices = cached?.ground === localGroundY ? cached?.choices : undefined
  if (hasSupports && !choices && lod !== 1) {
    // Use the collider tier even when the horizon mesh is requested first. Cache only station
    // choices, so a later tier needs neither the temporary faces nor another placement pass.
    const clearance = new MeshCollector(false, true)
    yield* emitBasePrimitives(clearance, plan, 1, true, localGroundY)
    choices = yield* clearance.emitSupports()
    yield
  }
  const m = new MeshCollector(buildCollider)
  // Only a base a player built asks for this (fuseDecks). On the lowest graphics level tier 2 is what somebody stands on.
  m.drawnRound = Boolean(plan.fuseDecks) && lod <= 2
  m.filletGuards = !plan.fuseDecks && !plan.perilune
  m.guardObstacles = roadObstacles(plan.primitives)
  yield* emitBasePrimitives(m, plan, lod, hasSupports && !choices, localGroundY)
  m.routeSurface = false
  yield
  const supportChoices = yield* m.emitSupports(choices)
  if (hasSupports && (!cached || cached.ground !== localGroundY)) {
    baseSupports.set(plan, { ground: localGroundY, choices: supportChoices })
  }
  yield
  yield* m.emitGuards(lod)
  const details = detail?.(m, plan, lod)
  if (details) yield* details
  yield
  return yield* m.finish(plan, lod)
}

function* emitBasePrimitives(
  m: MeshCollector, plan: SpaceBasePlan, lod: SpaceBaseLod, collectFaces: boolean, localGroundY?: LocalGround,
): Generator<SliceStep, void> {
  const roads = resolveRoads(plan.primitives, lod, localGroundY)
  // The arrival disc extends beyond both shoulders of the normal ramp lane.
  // Reserve it before choosing columns so all visual tiers and physics agree.
  if (collectFaces && plan.arrivalDisc) {
    const { x, y, z, radius } = plan.arrivalDisc
    m.clearance.reserve(x, z, radius, y, y + LEVIATHAN_MIN_CEILING)
  }
  // Only a base a player built asks for this; every other plan takes the plain path below.
  const fused = plan.fuseDecks
    ? fuseDecks(plan.primitives.filter((p): p is DeckSpec => p.kind === 'deck'), d => deckSideCount(d, lod), d => d.radius + DECK_RIM_OFFSET)
    : null
  const floorUnder = plan.fuseDecks ? floorsIn(plan.primitives) : undefined
  if (collectFaces && floorUnder) for (const p of plan.primitives) for (const circle of keptFree(p)) m.clearance.keepFree(...circle)
  for (const [index, prim] of plan.primitives.entries()) {
    yield
    m.clearance.owner = index
    m.railGaps = 'railGaps' in prim ? prim.railGaps : undefined
    m.routeSurface = prim.kind === 'deck' || prim.kind === 'room'
    m.collectFaces = collectFaces && prim.kind !== 'plinth'
    m.roadDepth = prim.kind === 'room' ? 0.7 : 'thickness' in prim ? prim.thickness : 0
    m.elevatedFloor = prim.kind === 'girih-rosette' && prim.orientation === 'horizontal' ||
      prim.kind === 'oasis-pool' || prim.kind === 'room'
    m.turnedAbout = (prim.kind === 'dome' || prim.kind === 'spire' || prim.kind === 'minaret' || prim.kind === 'oasis-pool') && prim.yaw
      ? { x: prim.x, z: prim.z, cos: Math.cos(prim.yaw), sin: Math.sin(prim.yaw) } : undefined
    if (collectFaces && prim.kind === 'ramp' && !prim.openTip) addGroundApproach(m.clearance, prim, localGroundY)
    switch (prim.kind) {
      case 'plinth': emitPlinth(m, prim, lod, localGroundY); break
      case 'deck': emitDeck(m, prim, lod, localGroundY, fused?.get(prim), plan.fuseDrawn !== false, floorUnder); break
      case 'avenue': yield* emitAvenue(m, prim, localGroundY, plan.avenueTerrainGrid); break
      case 'ramp': emitRamp(m, prim, lod, roads.get(index)!, localGroundY); break
      case 'overpass': emitOverpass(m, prim, lod, roads.get(index)!, localGroundY); break
      case 'skybridge': emitSkybridge(m, prim, lod, roads.get(index)!, localGroundY); break
      case 'room': emitRoom(m, prim, lod); break
      case 'dome': yield* emitDome(m, prim, lod); break
      case 'spire': emitSpire(m, prim, lod, localGroundY); break
      case 'arch': emitSweepingArch(m, prim, lod, localGroundY); break
      case 'onion-dome': emitOnionDome(m, prim, lod); break
      case 'ogee-arch': emitOgeeArch(m, prim, lod, localGroundY); break
      case 'minaret': emitMinaret(m, prim, lod, localGroundY); break
      case 'girih-rosette': emitGirihRosette(m, prim, lod); break
      case 'oasis-pool': emitOasisPool(m, prim, lod); break
      case 'sail': emitSail(m, prim, lod, footingBottomY(prim.x, prim.z, -6, localGroundY)); break
      case 'shard': m.volcanicGlass(() => emitShard(m, prim, lod, localGroundY)); break
    }
  }
  m.turnedAbout = undefined
}

/** Above 0 is weathered (spaceBaseFinish.ts). Volcanic glass is below it: nothing settles on it. */
export const SPACE_BASE_FINISH = { volcanicGlass: -1, plain: 0, shell: 1, concrete: 2, trim: 3, asphalt: 4 } as const

const ROLE_FINISH: Partial<Record<ArchMaterialRole, number>> = {
  deck: SPACE_BASE_FINISH.concrete,
  shell: SPACE_BASE_FINISH.shell,
  trim: SPACE_BASE_FINISH.trim,
}

/** Surface PBR + emissive metadata per opaque role: [roughness, metalness, emissiveBoost, pulseAmount]. */
const ROLE_SURFACE: Readonly<Record<Exclude<ArchMaterialRole, 'glass'>, readonly [number, number, number, number]>> = {
  shell: [0.54, 0.16, 0.0, 0.0],
  deck: [0.83, 0.0, 0.0, 0.0],
  trim: [0.57, 0.28, 0.0, 0.0],
  accent: [0.46, 0.32, 0.06, 0.0],
  glow: [0.36, 0.0, 1.05, 0.10],
  soil: [0.90, 0.02, 0.0, 0.0],
  foliage: [0.58, 0.04, 0.14, 0.0],
  blossom: [0.32, 0.06, 1.35, 0.22],
}

// Under the airless night sky the shell was nearly black between lamp strips.
// A faint blue-white fill follows the existing twilight gain, with a darker road
// and a brighter brushed edge so the bridge silhouette stays legible.
const MOON_SURFACE: typeof ROLE_SURFACE = {
  ...ROLE_SURFACE,
  shell: [0.45, 0.24, 0.085, 0],
  deck: [0.74, 0.08, 0.034, 0],
  trim: [0.46, 0.38, 0.045, 0],
  accent: [0.38, 0.44, 0.18, 0],
}

/**
 * What a vertex can be made of: its `surface` is [roughness, metalness, emissiveBoost, pulseAmount], its `finish`
 * one of SPACE_BASE_FINISH. A vertex says which by its place in this list, and the shader has the list
 * (spaceBaseFinish.ts): written out in full on every vertex it was half of all the memory a base took.
 */
export const SPACE_BASE_PARTS: { readonly surface: readonly [number, number, number, number]; readonly finish: number }[] = []
/** The place of a part in that list, where it is put when nothing before it was the same. */
function partAt(surface: readonly [number, number, number, number], finish: number): number {
  const at = SPACE_BASE_PARTS.findIndex(p => p.finish === finish && p.surface.every((v, i) => v === surface[i]))
  return at < 0 ? SPACE_BASE_PARTS.push({ surface, finish }) - 1 : at
}
/** Each opaque role's own part, and the pavement laid over it: only decks and trim carry an avenue. */
const partsOf = (table: typeof ROLE_SURFACE) => OPAQUE_ARCH_ROLES.map(role => {
  const surface = table[role as Exclude<ArchMaterialRole, 'glass'>], own = partAt(surface, ROLE_FINISH[role] ?? SPACE_BASE_FINISH.plain)
  return { own, paved: role === 'deck' || role === 'trim' ? partAt([0.94, 0, surface[2], surface[3]], SPACE_BASE_FINISH.asphalt) : own }
})
const ROLE_PARTS = partsOf(ROLE_SURFACE), MOON_PARTS = partsOf(MOON_SURFACE)
const VOLCANIC_GLASS_PART = partAt(VOLCANIC_GLASS_SURFACE, SPACE_BASE_FINISH.volcanicGlass)

/** Normals to within half a degree, in four bytes instead of twelve. */
function packedNormals(normals: Float32Array, out = new Int8Array(normals.length / 3 * 4), at = 0): Int8Array {
  for (let i = 0, k = at * 4; i < normals.length; i += 3, k += 4) {
    out[k] = Math.round(normals[i] * 127)
    out[k + 1] = Math.round(normals[i + 1] * 127)
    out[k + 2] = Math.round(normals[i + 2] * 127)
  }
  return out
}

/** Two bytes an index wherever they reach. */
const packedIndex = (indices: ArrayLike<number>, vertices: number): Uint16Array | Uint32Array =>
  vertices <= 65535 ? Uint16Array.from(indices) : Uint32Array.from(indices)

/**
 * Merge all opaque architectural + botanical roles into one `BufferGeometry` with a packed `aPaint` per vertex:
 * the square roots of its linear colour (dark colours keep their steps small) and its place in SPACE_BASE_PARTS.
 * So a whole multi-structure space base draws in one opaque draw call, at 20 bytes a vertex.
 */
export function buildMergedSolidBuffer(built: BuiltSpaceBase): THREE.BufferGeometry {
  return drain(mergedSolidBufferSteps(built))
}

/** `buildMergedSolidBuffer`, FINISH_PIECE triangles of one material role at a time (#866, #1511). */
export function* mergedSolidBufferSteps(built: BuiltSpaceBase): Generator<SliceStep, THREE.BufferGeometry> {
  let totalVerts = 0
  let totalIdx = 0
  for (const role of OPAQUE_ARCH_ROLES) {
    const d = built.meshes[role]
    totalVerts += d.positions.length / 3
    totalIdx += d.indices.length
  }
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Int8Array(totalVerts * 4)
  const paint = new Uint8Array(totalVerts * 4)
  const indices = totalVerts <= 65535 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx)
  const color = new THREE.Color()
  const painted = (from: number, to: number, part: number) => {
    const r = Math.round(Math.sqrt(color.r) * 255), g = Math.round(Math.sqrt(color.g) * 255), b = Math.round(Math.sqrt(color.b) * 255)
    for (let k = from * 4; k < to * 4; k += 4) { paint[k] = r; paint[k + 1] = g; paint[k + 2] = b; paint[k + 3] = part }
  }

  let vCursor = 0
  let iCursor = 0
  const pal = built.plan.palette
  const parts = pal.id === 'moon' ? MOON_PARTS : ROLE_PARTS
  for (const [r, role] of OPAQUE_ARCH_ROLES.entries()) {
    const d = built.meshes[role]
    const vCount = d.positions.length / 3
    if (vCount === 0) continue
    positions.set(d.positions, vCursor * 3)
    for (let from = 0; from < vCount; from += 3 * FINISH_PIECE) {
      const to = Math.min(vCount, from + 3 * FINISH_PIECE)
      packedNormals(d.normals.subarray(from * 3, to * 3), normals, vCursor + from)
      color.set(pal[role])
      painted(vCursor + from, vCursor + to, parts[r].own)
      yield
    }
    for (const { start, end } of d.avenueRanges ?? []) {
      // The shoulder stays lighter than the lane. Both are rough pavement, not architectural trim.
      color.set(role === 'deck' ? pal.deck : pal.trim).multiplyScalar(role === 'deck' ? 0.58 : 0.86)
      painted(vCursor + start, vCursor + end, parts[r].paved)
    }
    for (const { start, end } of d.glassRanges ?? []) {
      color.set(pal[role]).multiplyScalar(VOLCANIC_GLASS_BODY)
      painted(vCursor + start, vCursor + end, VOLCANIC_GLASS_PART)
    }
    for (let k = 0; k < d.indices.length; k++) {
      if (k % (3 * FINISH_PIECE) === 0) yield
      indices[iCursor + k] = d.indices[k] + vCursor
    }
    vCursor += vCount
    iCursor += d.indices.length
    yield
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 4, true))
  geom.setAttribute('aPaint', new THREE.BufferAttribute(paint, 4, true))
  geom.setIndex(new THREE.BufferAttribute(indices, 1))
  geom.computeBoundingBox()
  geom.computeBoundingSphere()
  return geom
}

/** Build the crystal glass `BufferGeometry` for all Buckminster domes & hangar skylights in 1 draw call. */
export function buildGlassBuffer(built: BuiltSpaceBase): THREE.BufferGeometry | null {
  const d = built.meshes.glass
  if (d.indices.length === 0) return null
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(d.positions, 3))
  geom.setAttribute('normal', new THREE.BufferAttribute(packedNormals(d.normals), 4, true))
  geom.setIndex(new THREE.BufferAttribute(packedIndex(d.indices, d.positions.length / 3), 1))
  geom.computeBoundingBox()
  geom.computeBoundingSphere()
  return geom
}

/** Create a Three.js `Group` wearing the archetype's palette for standalone tests or lab display. */
export function buildSpaceBaseThreeGroup(built: BuiltSpaceBase): THREE.Group {
  const group = new THREE.Group()
  group.name = `space-base-${built.plan.archetype}-${built.plan.seed}`
  const pal = built.plan.palette
  for (const role of ALL_ARCH_ROLES) {
    const data = built.meshes[role]
    if (data.indices.length === 0) continue
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3))
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    const isGlass = role === 'glass'
    const isGlow = role === 'glow' || role === 'blossom'
    const mat = new THREE.MeshStandardMaterial({
      color: pal[role],
      roughness: isGlass ? 0.14 : isGlow ? 0.22 : role === 'deck' ? 0.65 : role === 'soil' ? 0.9 : 0.42,
      metalness: isGlass ? 0.15 : role === 'trim' ? 0.55 : role === 'foliage' || role === 'soil' ? 0.04 : 0.18,
      emissive: isGlow ? pal[role] : isGlass ? pal.glass : 0x000000,
      emissiveIntensity: role === 'glow' ? 2.2 : role === 'blossom' ? 1.3 : isGlass ? 0.22 : 0,
      transparent: isGlass,
      opacity: isGlass ? 0.36 : 1,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geom, mat)
    mesh.name = `${group.name}-${role}`
    mesh.castShadow = !isGlass
    mesh.receiveShadow = true
    group.add(mesh)
  }
  return group
}

// Guard surfaces collide with chassis but do not supply ground to suspension rays.
const GROUP_BASE_GUARD = 0x0010
/** A face whose normal rises less than this (45 degrees) is a wall, or a ceiling: nobody drives on it. */
const WALL_NORMAL_Y = Math.SQRT1_2
/** The other solids of a base, moved and removed with its road surface. */
const companions = new WeakMap<RAPIER.Collider, readonly RAPIER.Collider[]>()
/** Of those, what is there to be driven into or stood on: the road, walls and columns, never a rail or a dome's glass. */
const solidOnes = new WeakMap<RAPIER.Collider, readonly RAPIER.Collider[]>()

/**
 * A base's faces by how a vehicle meets them, over the same vertices: driven on, a thin wall, or part of a solid piece.
 * The flat top of a solid piece is driven on as well: a kerb, a step or a roof is ground to a wheel.
 */
export function splitCollider({ vertices, indices, solids = [], roadEnd = 0 }: ColliderMeshData): { road: Uint32Array; walls: Uint32Array; solids: Float32Array[] } {
  const road: number[] = [], walls: number[] = [], height = (at: number) => vertices[indices[at] * 3 + 1]
  let piece = 0, middle = 0
  for (let i = 0; i < indices.length; i += 3) {
    while (piece < solids.length && i >= solids[piece][1]) piece++
    const solid = piece < solids.length && i >= solids[piece][0]
    if (solid && i === solids[piece][0]) {
      const [start, end] = solids[piece]
      let low = Infinity, high = -Infinity
      for (let k = start; k < end; k++) { low = Math.min(low, height(k)); high = Math.max(high, height(k)) }
      middle = (low + high) / 2
    }
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = vertices[b] - vertices[a], uy = vertices[b + 1] - vertices[a + 1], uz = vertices[b + 2] - vertices[a + 2]
    const vx = vertices[c] - vertices[a], vy = vertices[c + 1] - vertices[a + 1], vz = vertices[c + 2] - vertices[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const steep = i >= roadEnd && ny < WALL_NORMAL_Y * Math.hypot(nx, ny, nz)
    if (solid && (steep || (height(i) + height(i + 1) + height(i + 2)) / 3 <= middle)) continue
    const list = steep ? walls : road
    list.push(indices[i], indices[i + 1], indices[i + 2])
  }
  return {
    road: new Uint32Array(road), walls: new Uint32Array(walls),
    solids: solids.map(([start, end]) => corners(vertices, indices.subarray(start, end))),
  }
}

/** The different corners of some faces. Every face brings its own copies, and a hull costs by the point. */
function corners(vertices: Float32Array, indices: Uint32Array): Float32Array {
  const found: number[] = []
  for (const index of indices) {
    const x = vertices[index * 3], y = vertices[index * 3 + 1], z = vertices[index * 3 + 2]
    let k = 0
    while (k < found.length && (found[k] !== x || found[k + 1] !== y || found[k + 2] !== z)) k += 3
    if (k === found.length) found.push(x, y, z)
  }
  return new Float32Array(found)
}

/**
 * Attach a base's solids: the road surface, whose handle stands for the base, then its walls, columns and rails.
 * A column, a tower base or an arch is a convex solid with the road's grip. As a hollow shell it let the corner of a
 * truck that slid along a rail through its side, pushed that corner from both faces at once, and held it (#1115).
 * A thin wall is as slippery as a rail, so a vehicle pressed against one slides off along it.
 */
export function attachSpaceBaseCollider(
  world: RAPIER.World,
  built: BuiltSpaceBase,
  origin: { readonly x: number; readonly y: number; readonly z: number } = { x: 0, y: 0, z: 0 },
  yaw = 0,
): RAPIER.Collider {
  return drain(spaceBaseColliderSteps(world, built, origin, yaw))
}

/** A large town can have hundreds of solid pieces. Its owner closes this
 * iterator on a world change, including between two convex hulls. */
export function* spaceBaseColliderSteps(
  world: RAPIER.World, built: BuiltSpaceBase,
  origin: { readonly x: number; readonly y: number; readonly z: number }, yaw: number,
): Generator<SliceStep, RAPIER.Collider> {
  const halfYaw = yaw * 0.5
  const place = (desc: RAPIER.ColliderDesc) => desc
    .setTranslation(origin.x, origin.y, origin.z)
    .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
  const mesh = (vertices: Float32Array, indices: Uint32Array) =>
    place(RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
  const ground = (desc: RAPIER.ColliderDesc) => world.createCollider(desc
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(0.9))
  const slippery = (desc: RAPIER.ColliderDesc, group: number) => world.createCollider(desc
    .setCollisionGroups(groups(group, GROUP_ALL))
    .setFriction(0.08)
    .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
    .setRestitution(0)
    .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min))
  const { vertices, indices, guards, solids: pieces = [] } = built.collider, split = splitCollider(built.collider)
  // A piece with nothing to drive on (a wall a player set on its own) is the base's one solid: there is no mesh of no faces.
  const { road, walls, solids } = split.road.length ? split : { road: indices, walls: new Uint32Array(0), solids: [] }
  yield
  const surface = ground(mesh(vertices, road))
  const others: RAPIER.Collider[] = []
  companions.set(surface, others)
  let done = false
  try {
    const loop = built.collider.loop
    if (loop || built.collider.banked) bankedSurfaces.add(surface)
    if (loop) {
      const track = ground(mesh(loop.vertices, loop.indices))
      loopSurfaces.add(track)
      others.push(track)
    }
    let thin = walls
    for (const [i, points] of solids.entries()) {
      if (i % 16 === 0) yield
      try {
        others.push(ground(place(RAPIER.ColliderDesc.convexHull(points)!)))
      } catch {
        // Too flat to be solid: it still stands there, as a thin wall.
        thin = new Uint32Array([...thin, ...indices.subarray(...pieces[i])])
      }
    }
    yield
    if (thin.length) others.push(slippery(mesh(vertices, thin), GROUP_TERRAIN))
    solidOnes.set(surface, [surface, ...others])
    if (guards) others.push(slippery(mesh(guards.vertices, guards.indices), GROUP_BASE_GUARD))
    const shell = built.collider.shell
    if (shell) {
      // No internal-edge fixing: a plain trimesh pushes a body back to the side it came from.
      others.push(world.createCollider(RAPIER.ColliderDesc.trimesh(shell.vertices, shell.indices)
        .setTranslation(origin.x, origin.y, origin.z)
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.3)))
    }
    done = true
    return surface
  } finally {
    if (!done) removeSpaceBaseCollider(world, surface)
  }
}

/** The solid parts of a base by its road's collider, for asking what is in the way (build/builtSolid.ts). */
export const solidParts = (surface: RAPIER.Collider): readonly RAPIER.Collider[] => solidOnes.get(surface) ?? [surface]

/** A world wrap moves the road and its companions to the same tile without recreating them. */
export function translateSpaceBaseCollider(
  surface: RAPIER.Collider,
  position: { readonly x: number; readonly y: number; readonly z: number },
): void {
  surface.setTranslation(position)
  for (const other of companions.get(surface) ?? []) if (other.isValid()) other.setTranslation(position)
}

/** Keep a base's solids for asking about, out of everybody's way. */
export function sleepSpaceBaseCollider(surface: RAPIER.Collider): void {
  for (const c of [surface, ...companions.get(surface) ?? []]) if (c.isValid()) c.setEnabled(false)
}

/** Remove every solid of the base; the road's handle is the base's identity. */
export function removeSpaceBaseCollider(world: RAPIER.World, surface: RAPIER.Collider): void {
  for (const other of companions.get(surface) ?? []) if (other.isValid()) world.removeCollider(other, true)
  companions.delete(surface)
  if (surface.isValid()) world.removeCollider(surface, true)
}

/** Export a `BuiltSpaceBase` (plus an optional Omega Leviathan scale silhouette) to OBJ text for Blender renders. */
export function exportSpaceBaseObj(built: BuiltSpaceBase, includeScaleVehicle = true): string {
  const lines: string[] = [`# Mira SpaceBase ${built.plan.archetype} seed=${built.plan.seed}`]
  let vOffset = 1
  for (const role of ALL_ARCH_ROLES) {
    const data = built.meshes[role]
    if (data.indices.length === 0) continue
    lines.push(`o base_${role}`, `usemtl ${role}`)
    for (let i = 0; i < data.positions.length; i += 3) {
      lines.push(`v ${data.positions[i].toFixed(4)} ${data.positions[i + 1].toFixed(4)} ${data.positions[i + 2].toFixed(4)}`)
    }
    for (let i = 0; i < data.indices.length; i += 3) {
      lines.push(`f ${data.indices[i] + vOffset} ${data.indices[i + 1] + vOffset} ${data.indices[i + 2] + vOffset}`)
    }
    vOffset += data.positions.length / 3
  }
  if (includeScaleVehicle) {
    const pose = built.plan.scaleVehiclePose
    const vm = new MeshCollector()
    const cosY = Math.cos(pose.yaw), sinY = Math.sin(pose.yaw)
    const pt = (lx: number, ly: number, lz: number): V3 => [
      pose.x + lx * cosY + lz * sinY, pose.y + ly, pose.z - lx * sinY + lz * cosY,
    ]
    const [bx, by, bz] = pt(0, 1.35, 0)
    vm.addBox('accent', bx, by, bz, LEVIATHAN_ENVELOPE.width * 0.44, 0.58, LEVIATHAN_ENVELOPE.length * 0.48, pose.yaw)
    const [cx, cy, cz] = pt(0, 2.38, -0.35)
    vm.addBox('glass', cx, cy, cz, LEVIATHAN_ENVELOPE.width * 0.38, 0.48, LEVIATHAN_ENVELOPE.length * 0.28, pose.yaw)
    for (const wz of [-1.9, 1.0, 2.25]) {
      for (const side of [-1, 1]) {
        const [wx, wy, wzz] = pt(side * 1.18, 0.62, wz)
        vm.addBox('trim', wx, wy, wzz, 0.24, 0.62, 0.62, pose.yaw)
      }
    }
    const [hx, hy, hz] = pt(0, 1.45, -LEVIATHAN_ENVELOPE.length * 0.49)
    vm.addBox('glow', hx, hy, hz, 0.9, 0.14, 0.08, pose.yaw)
    const vBuilt = drain(vm.finish(built.plan, 1))
    for (const role of ALL_ARCH_ROLES) {
      const data = vBuilt.meshes[role]
      if (data.indices.length === 0) continue
      lines.push(`o leviathan_${role}`, `usemtl vehicle_${role}`)
      for (let i = 0; i < data.positions.length; i += 3) {
        lines.push(`v ${data.positions[i].toFixed(4)} ${data.positions[i + 1].toFixed(4)} ${data.positions[i + 2].toFixed(4)}`)
      }
      for (let i = 0; i < data.indices.length; i += 3) {
        lines.push(`f ${data.indices[i] + vOffset} ${data.indices[i + 1] + vOffset} ${data.indices[i + 2] + vOffset}`)
      }
      vOffset += data.positions.length / 3
    }
  }
  return lines.join('\n') + '\n'
}
