/**
 * Draws a world's caverns (`data.caverns`) and gives them colliders (issue #288).
 *
 * Each cavern is two meshes built by cavernVolume.ts from the same rock field:
 *
 *  - the hill's surface over the carved pit, drawn with the terrain's own material, so it is
 *    the ground: same colour, same grain, same response to every ground setting, and no
 *    pipeline of its own;
 *  - the rock of the tunnel, chamber and portal collar, in the world's cave rock material
 *    (rockMaterial.ts): the ground's colour at the lip, the reef's stone inside.
 *
 * Two discrete levels of detail, switched per cavern by distance (docs/PERFORMANCE-STANDARDS.md,
 * section 4): the field meshed at 1 m, and at 2 m with a quarter of the triangles. Both use the
 * same two materials, so the switch builds nothing.
 *
 * The collider is one triangle mesh of roof, walls and collar at full detail. The floor is the
 * terrain's heightfield (cavernLayout.ts carved it), so wheels, the camera and the nets for
 * broken states all stand on the ground they already know.
 */
import * as THREE from 'three/webgpu'
import type { System } from '../../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { retire } from '../../../core/retire'
import { horizonState, markStaticCurveTree } from '../../curve'
import type { TerrainMaterial } from '../material'
import type { HeightSampler } from '../sampler'
import type { CavernPlacement } from './cavernShape'
import { type CavernVolume, buildCavernVolume } from './cavernVolume'
import { terrainClipmap } from '../../../../shared/previewParams'
import { type CaveRock, caveRockGeometry } from './rockMaterial'
import { cavernSunShare } from './sunReach'
import { horizonSky, horizonToward } from '../../sky/horizonSky'
import { caveBounce } from './caveBounce'

/** The cave fill's sun share (#602) is measured only for caverns this near the camera (m). */
const SUN_NEAR = 600
/** ...and again only once the sun has moved this far from where it was measured: cos(1 degree). */
const SUN_STEP_COS = Math.cos(Math.PI / 180)
/** How fast the drawn share eases to a new measurement, per second. */
const SUN_EASE = 2
import { freezeMatrix } from '../../staticMatrix'

/** Beyond this distance from a cavern the 2 m mesh is drawn. */
const LOD_DISTANCE = 240
const _colPos = { x: 0, y: 0, z: 0 }

interface CavernEntry {
  placement: CavernPlacement
  /** Per level of detail: the hill's surface and the rock. */
  levels: { ground: THREE.Mesh; rock: THREE.Mesh }[]
  collider: RAPIER.Collider
  colX: number
  colZ: number
  top: number
  lodDSq: number
  horizBase: number
  topAngleInvR: number
  /** The cave fill's sun share (#602): the sun it was last measured for, and the share drawn and aimed at. */
  sun: { x: number; y: number; z: number; target: number; share: number; measured: boolean }
  /** The horizon colour this cavern's mouth looks at (#644). */
  mouthSky: [number, number, number]
}

export interface CavernStats {
  count: number
  /** Triangles at full detail and at the far level, and in the collider. */
  near: number
  far: number
  collider: number
  /** Milliseconds building the volumes, both levels. */
  ms: number
}

function groundGeometry(v: CavernVolume, useCaveRock: boolean): THREE.BufferGeometry {
  if (useCaveRock) {
    const n = v.ground.volcanic.length
    const ones = new Float32Array(n).fill(1)
    const zeros = new Float32Array(n)
    return caveRockGeometry('cavern-ground', {
      positions: v.ground.positions,
      normals: v.ground.normals,
      volcanic: v.ground.volcanic,
      skin: ones,
      light: ones,
      glow: zeros,
      indices: v.ground.indices,
    })
  }
  const g = new THREE.BufferGeometry()
  g.name = 'cavern-ground'
  // The terrain chunks' own attributes, so the terrain's material draws it as it draws them.
  g.setAttribute('position', new THREE.BufferAttribute(v.ground.positions, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(v.ground.normals, 3))
  g.setAttribute('volcanic', new THREE.BufferAttribute(v.ground.volcanic, 1))
  g.setAttribute('road', new THREE.BufferAttribute(v.ground.road, 1))
  g.setIndex(new THREE.BufferAttribute(v.ground.indices, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

function rockGeometry(v: CavernVolume): THREE.BufferGeometry {
  return caveRockGeometry('cavern-rock', {
    ...v.rock, light: v.rock.occlusion, glow: new Float32Array(v.rock.skin.length), fill: v.rock.fill, mouth: v.rock.mouth,
  })
}

export class Caverns implements System {
  private readonly group = new THREE.Group()
  private readonly entries: CavernEntry[] = []
  private drawDistance = 1600
  /** What the last rebuild made, for diagnostics and the capture tool. */
  stats: CavernStats = { count: 0, near: 0, far: 0, collider: 0, ms: 0 }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    private readonly look: TerrainMaterial,
    /** The world's cave rock (rockMaterial.ts), shared with the spring caves. Not owned here. */
    private readonly caveRock: CaveRock,
  ) {
    this.group.name = 'caverns'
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
      for (const level of entry.levels) {
        this.group.remove(level.ground, level.rock)
        level.ground.geometry.dispose()
        level.rock.geometry.dispose()
        retire(level.ground, level.rock)
      }
      if (entry.collider.isValid()) this.world.removeCollider(entry.collider, true)
    }
    this.entries.length = 0
    this.placedInvR = NaN
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    const stats: CavernStats = { count: 0, near: 0, far: 0, collider: 0, ms: 0 }
    for (const c of data.caverns ?? []) {
      const levels: CavernEntry['levels'] = []
      let collider: RAPIER.Collider | null = null
      let top = c.y
      for (const voxel of [1, 2]) {
        const volume = buildCavernVolume(data, c, voxel)
        stats.ms += volume.ms
        // When terrain.clipmap is active, the clipmap owns its own TerrainMaterial instance;
        // reusing caveRock.material with skin=1 matches the terrain lip via look.groundColour
        // and avoids compiling a second 144 KB non-clipmap fragment_terrain shader on cold entry.
        const useCaveRock = terrainClipmap.value > 0
        const ground = new THREE.Mesh(groundGeometry(volume, useCaveRock), useCaveRock ? this.caveRock.material : this.look.material)
        const rock = new THREE.Mesh(rockGeometry(volume), this.caveRock.material)
        for (const mesh of [ground, rock]) {
          mesh.castShadow = true
          mesh.receiveShadow = true
          mesh.position.set(c.centreX, 0, c.centreZ)
          freezeMatrix(mesh)
          this.group.add(mesh)
        }
        ground.name = `cavern-ground-${voxel}m`
        rock.name = `cavern-rock-${voxel}m`
        levels.push({ ground, rock })
        const triangles = (volume.ground.indices.length + volume.rock.indices.length) / 3
        if (voxel === 1) {
          stats.near += triangles
          stats.collider += volume.collider.indices.length / 3
          top = ground.geometry.boundingBox!.max.y
          const desc = RAPIER.ColliderDesc.trimesh(volume.collider.vertices, volume.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            .setFriction(1)
            .setTranslation(c.centreX, 0, c.centreZ)
          collider = this.world.createCollider(desc)
        } else stats.far += triangles
      }
      const lodD = LOD_DISTANCE + c.clearRadius
      this.entries.push({ placement: c, levels, collider: collider!, colX: c.centreX, colZ: c.centreZ, top, lodDSq: lodD * lodD, horizBase: 0, topAngleInvR: -1, sun: { x: 0, y: -2, z: 0, target: 0, share: 0, measured: false }, mouthSky: [0, 0, 0] })
      stats.count++
    }
    this.stats = stats
    this.sunCursor = 0
    this.lastSyncX = NaN
    this.lastSyncZ = NaN
    markStaticCurveTree(this.group)
    this.place()
  }

  private lastSyncX = NaN
  private lastSyncZ = NaN
  private placedCamX = NaN
  private placedCamZ = NaN
  private placedHsX = NaN
  private placedHsZ = NaN
  private placedInvR = NaN
  private placedEyeMargin = NaN
  private placedSeaAngle = NaN
  private placedDrawDist = NaN
  /** Shift each collider to the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    if (!this.entries.length) return
    const sdx = px - this.lastSyncX, sdz = pz - this.lastSyncZ
    if (sdx * sdx + sdz * sdz < 36) return
    this.lastSyncX = px
    this.lastSyncZ = pz
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]
      const c = entry.placement
      const relX = c.centreX - px, relZ = c.centreZ - pz
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      if (wx === entry.colX && wz === entry.colZ) continue
      entry.colX = wx
      entry.colZ = wz
      if (entry.collider.isValid()) {
        _colPos.x = wx; _colPos.z = wz
        entry.collider.setTranslation(_colPos)
      }
    }
  }

  private place(): void {
    if (!this.entries.length || !this.camera) return
    const cam = this.camera.position
    const size = this.sampler.data.size
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.placedCamX && cam.z === this.placedCamZ &&
      hs.x === this.placedHsX && hs.z === this.placedHsZ &&
      hsInvR === this.placedInvR && hs.eyeAngleMargin === this.placedEyeMargin &&
      hs.seaHorizonAngle === this.placedSeaAngle && this.drawDistance === this.placedDrawDist
    ) return
    this.placedCamX = cam.x; this.placedCamZ = cam.z
    this.placedHsX = hs.x; this.placedHsZ = hs.z
    this.placedInvR = hsInvR; this.placedEyeMargin = hs.eyeAngleMargin
    this.placedSeaAngle = hs.seaHorizonAngle; this.placedDrawDist = this.drawDistance
    const camX = cam.x, camZ = cam.z
    const hsX = hs.x, hsZ = hs.z, hsR = hs.R
    const drawDist = this.drawDistance
    const half = size * 0.5, invSize = 1 / size
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR + 30 : 0
    for (let ei = 0; ei < this.entries.length; ei++) {
      const entry = this.entries[ei]
      const c = entry.placement
      const relX = c.centreX - camX, relZ = c.centreZ - camZ
      const wx = relX >= -half && relX < half ? c.centreX : c.centreX - size * Math.floor(relX * invSize + 0.5)
      const wz = relZ >= -half && relZ < half ? c.centreZ : c.centreZ - size * Math.floor(relZ * invSize + 0.5)
      const dx = wx - camX, dz = wz - camZ
      const distSq = dx * dx + dz * dz
      // The hill's surface over the pit is ground: it is drawn as far as the ground is.
      let visible = true
      if (hsInvR > 0) {
        const top = entry.top + 12
        let maxDist: number
        if (top > 0) {
          if (entry.topAngleInvR !== hsInvR) {
            entry.topAngleInvR = hsInvR
            entry.horizBase = Math.acos(hsR / (hsR + top + 2)) * hsR + c.clearRadius + 30
          }
          maxDist = eyeDist + entry.horizBase
        } else {
          maxDist = seaDist + c.clearRadius
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        visible = hdx * hdx + hdz * hdz <= maxDist * maxDist
      }
      const levels = entry.levels
      if (!visible) {
        for (let i = 0; i < levels.length; i++) {
          const level = levels[i]
          if (level.ground.visible) level.ground.visible = false
          if (level.rock.visible) level.rock.visible = false
        }
        continue
      }
      const drawD = drawDist + c.clearRadius
      const near = distSq <= entry.lodDSq
      const rockInRange = distSq <= drawD * drawD
      for (let i = 0; i < levels.length; i++) {
        const level = levels[i]
        const on = (i === 0) === near
        if (on) {
          if (level.ground.position.x !== wx || level.ground.position.z !== wz) { level.ground.position.set(wx, 0, wz); level.ground.updateMatrix() }
          if (level.rock.position.x !== wx || level.rock.position.z !== wz) { level.rock.position.set(wx, 0, wz); level.rock.updateMatrix() }
        }
        if (level.ground.visible !== on) level.ground.visible = on
        const rockOn = on && rockInRange
        if (level.rock.visible !== rockOn) level.rock.visible = rockOn
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const entry of this.entries) for (const level of entry.levels) { yield level.ground; yield level.rock }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(): void {
    this.place()
  }

  /** Round-robin cursor: at most one cavern's sun share is worked out a frame. */
  private sunCursor = 0
  private lastSunMs = NaN

  /**
   * The sun's direction (#602, the cave fill): how much of each cavern's floor it lights, put on
   * that cavern's meshes for rockMaterial.ts. Bounded so it never costs a frame:
   *  - nothing at all while the fill is off (light.caveBounce 0, the production default);
   *  - only caverns within SUN_NEAR of the camera (a world has at most one today, cavernLayout.ts);
   *  - at most one cavern's rays a frame (about 1 ms), taking turns;
   *  - a cavern's share is worked out again only once the sun has moved SUN_STEP from where it was
   *    last measured (at the shortest 240 s day, about 1.5 times a second), and the share drawn
   *    eases toward it, so a step never shows.
   */
  setSun(dir: { x: number; y: number; z: number }): void {
    if (caveBounce.value <= 0 || !this.entries.length) return
    const now = performance.now()
    const dt = Number.isFinite(this.lastSunMs) ? Math.min(0.25, (now - this.lastSunMs) / 1000) : 0
    this.lastSunMs = now
    const cam = this.camera?.position
    const n = this.entries.length
    for (let k = 0; k < n; k++) {
      const entry = this.entries[(this.sunCursor + k) % n]
      const sun = entry.sun
      const near = !cam || (cam.x - entry.colX) ** 2 + (cam.z - entry.colZ) ** 2 < SUN_NEAR * SUN_NEAR
      if (!near || dir.x * sun.x + dir.y * sun.y + dir.z * sun.z > SUN_STEP_COS) continue
      sun.x = dir.x; sun.y = dir.y; sun.z = dir.z
      sun.target = cavernSunShare(this.sampler.data, entry.placement, dir)
      // A first measurement is shown at once; later ones ease in.
      if (!sun.measured) { sun.share = sun.target; sun.measured = true }
      this.sunCursor = (this.sunCursor + k + 1) % n
      break
    }
    const ease = Math.min(1, dt * SUN_EASE)
    for (const entry of this.entries) {
      const sun = entry.sun
      sun.share += (sun.target - sun.share) * ease
      for (const level of entry.levels) { level.ground.userData.caveSunShare = sun.share; level.rock.userData.caveSunShare = sun.share }
    }
  }

  /**
   * The sky each cavern's mouth looks at (#644): the horizon colour in its outward direction this
   * frame, put on its meshes for rockMaterial.ts. A few multiplies a cavern; called only while
   * light.caveMouthSky is on.
   */
  setMouthSky(): void {
    if (!horizonSky.valid) return
    for (const entry of this.entries) {
      const c = entry.placement
      const colour = horizonToward(-c.dirX, -c.dirZ, entry.mouthSky)
      for (const level of entry.levels) { level.ground.userData.caveMouthSky = colour; level.rock.userData.caveMouthSky = colour }
    }
  }

  dispose(): void {
    this.clear()
    this.scene.remove(this.group)
  }
}
