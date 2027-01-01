/** King of the Hill marks the two ground boundaries. No crown rides on the vehicle. */
import * as THREE from 'three/webgpu'
import type { HillZone } from '../../shared/protocol'
import type { Game, System } from '../core/Game'
import { retire } from '../core/retire'
import { Hologram, Ribbons } from '../world/markers/hologram'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'

export type HillTint = 'free' | 'mine' | 'theirs' | 'contested'

const TINTS: Record<HillTint, THREE.Color> = {
  free: new THREE.Color(1.0, 0.72, 0.08),
  mine: new THREE.Color(0.1, 1.0, 0.25),
  theirs: new THREE.Color(1.0, 0.12, 0.05),
  contested: new THREE.Color(0.75, 0.15, 1.0),
}
const HEIGHT = 70

/** A fine luminous rail below a broken range scale and a fading vertical veil. */
function hillBoundary() {
  const lines = new Ribbons()
  const point = (i: number, y: number) => {
    const a = i * Math.PI / 64
    return new THREE.Vector3(Math.cos(a), y, Math.sin(a))
  }
  for (let i = 0; i < 128; i++) {
    const band = (lo: number, hi: number, opacity: number) =>
      lines.band(point(i, lo), point(i, hi), point(i + 1, lo), point(i + 1, hi), opacity)
    band(0, 2.5, 0.92)
    if (i % 4 !== 0) band(9, 10.4, 0.68)
    lines.band(point(i, 2.5), point(i + 1, 2.5), point(i, HEIGHT), point(i + 1, HEIGHT), 0.32, 0, 1)
  }
  return lines.geometry()
}
/** Walls vanish as the camera comes within this range of them (start, fully gone). */
const FADE_FAR = 55
const FADE_NEAR = 15
const INV_FADE_SPAN = 1 / (FADE_FAR - FADE_NEAR)
/** Ground posts along both edges: spacing in metres, height, and a cap on how many. */
const POST_SPACING = 14
const POST_HEIGHT = 7
const MAX_POSTS = 120

/** What the marker needs from the terrain: ground height for the posts. */
export interface HillGround {
  heightAt(x: number, z: number): number
}

export class HillMarker implements System {
  tint: HillTint = 'free'
  private readonly group = new THREE.Group()
  private readonly walls: Hologram[] = []
  private readonly postMaterial: THREE.MeshBasicMaterial
  private readonly posts: THREE.InstancedMesh
  private readonly cam = new THREE.Vector3()
  private time = 0
  private zone: HillZone | null = null
  private lastZoneX = NaN
  private lastZoneZ = NaN
  private lastZoneInner = NaN
  private lastZoneOuter = NaN
  private lastZoneYMin = NaN
  private lastZoneYMax = NaN
  private readonly postMatScratch = new THREE.Matrix4()
  /** Whole-tile displacement of the drawn zone, x and z; see setImage. */
  private readonly image = new THREE.Vector2()
  private disposed = false

  constructor(private readonly game: Game, private readonly ground: HillGround) {
    for (let w = 0; w < 2; w++) {
      const wall = new Hologram(game, hillBoundary())
      wall.renderOrder = 10
      wall.tint.copy(TINTS.free)
      this.walls.push(wall)
      this.group.add(wall)
    }
    // Posts live in world space (each stands on the ground), not in the wall group.
    this.postMaterial = new THREE.MeshBasicMaterial({ color: TINTS.free.clone(), transparent: true, opacity: 0.9 })
    const postGeo = new THREE.CylinderGeometry(0.18, 0.18, POST_HEIGHT, 12, 1).translate(0, POST_HEIGHT / 2, 0)
    this.posts = new THREE.InstancedMesh(postGeo, this.postMaterial, MAX_POSTS)
    this.posts.frustumCulled = false
    // Seed one zero-scale instance while hidden so covered precompile builds the instanced
    // post pipeline without issuing a zero-instance draw; setZone/placePosts overwrites it.
    this.postMatScratch.makeScale(0, 0, 0)
    this.posts.setMatrixAt(0, this.postMatScratch)
    this.posts.instanceMatrix.needsUpdate = true
    this.posts.count = 1
    this.group.visible = false
    this.posts.visible = false
    registerAcrossWater(this.group, 'above')
    registerAcrossWater(this.posts, 'above')
    game.scene.add(this.group, this.posts)
    // Left out of filmed shots (Game.hideInCapture, issue 535).
    if (typeof game.hideInCapture === 'function') this.unhide.push(game.hideInCapture(this.group), game.hideInCapture(this.posts))
  }

  precompileMeshes(): Iterable<THREE.Mesh> {
    return [this.walls[0], this.posts]
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  setZone(zone: HillZone | null): void {
    const valid = zone !== null
      && Number.isFinite(zone.x) && Number.isFinite(zone.z)
      && Number.isFinite(zone.inner) && Number.isFinite(zone.outer) && zone.outer > 0
      && Number.isFinite(zone.yMin) && Number.isFinite(zone.yMax)
    if (!valid) {
      this.zone = null
      this.lastZoneX = NaN
      this.group.visible = false
      this.posts.visible = false
      return
    }
    this.zone = zone
    this.group.visible = true
    this.posts.visible = true
    this.group.position.set(zone.x + this.image.x, zone.yMin, zone.z + this.image.y)
    if (
      zone.x === this.lastZoneX && zone.z === this.lastZoneZ &&
      zone.inner === this.lastZoneInner && zone.outer === this.lastZoneOuter &&
      zone.yMin === this.lastZoneYMin && zone.yMax === this.lastZoneYMax
    ) return
    this.lastZoneX = zone.x; this.lastZoneZ = zone.z
    this.lastZoneInner = zone.inner; this.lastZoneOuter = zone.outer
    this.lastZoneYMin = zone.yMin; this.lastZoneYMax = zone.yMax
    const [inner, outer] = this.walls
    // A disc zone has no inner wall.
    inner.visible = zone.inner > 1
    inner.scale.set(Math.max(zone.inner, 0.01), 1, Math.max(zone.inner, 0.01))
    outer.scale.set(zone.outer, 1, zone.outer)
    this.placePosts(zone)
  }

  get visible(): boolean {
    return this.group.visible
  }

  /**
   * Draw the zone displaced by whole tiles of a wrapping world, so it stands at the image
   * nearest the player. The posts' heights hold: the ground repeats with the tile.
   */
  setImage(dx: number, dz: number): void {
    const safeDx = Number.isFinite(dx) ? dx : 0
    const safeDz = Number.isFinite(dz) ? dz : 0
    if (safeDx === this.image.x && safeDz === this.image.y) return
    this.image.set(safeDx, safeDz)
    if (this.zone) this.group.position.set(this.zone.x + safeDx, this.zone.yMin, this.zone.z + safeDz)
    this.posts.position.set(safeDx, 0, safeDz)
  }

  update(dt: number): void {
    const zone = this.zone
    if (!zone || this.disposed) return
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.time += safeDt
    // Ease between tints so a capture reads as a change, not a flicker; breathe gently.
    const k = Math.min(1, safeDt * 4)
    const breathe = 0.88 + Math.sin(this.time * 2.2) * 0.12
    const camera = this.game.camera
    if (camera.parent === null || camera.parent === this.game.scene) {
      this.cam.copy(camera.position)
    } else {
      camera.getWorldPosition(this.cam)
    }
    const dx = this.cam.x - zone.x - this.image.x
    const dz = this.cam.z - zone.z - this.image.y
    const d = Math.sqrt(dx * dx + dz * dz)
    const target = TINTS[this.tint]
    const tr = target.r, tg = target.g, tb = target.b
    const pCol = this.postMaterial.color
    const tintSettled = pCol.r === tr && pCol.g === tg && pCol.b === tb
    for (let w = 0; w < 2; w++) {
      // A landmark from afar; out of the way up close, where the posts mark the edge instead.
      const near = Math.abs(d - (w === 0 ? zone.inner : zone.outer))
      const fade = smooth((near - FADE_NEAR) * INV_FADE_SPAN)
      const visible = fade > 0.01 && (w === 1 || zone.inner > 1)
      if (this.walls[w].visible !== visible) this.walls[w].visible = visible
      const wall = this.walls[w]
      wall.tint.lerp(target, k)
      wall.light.set(breathe * fade, 1, this.time * 2.2)
    }
    if (!tintSettled) {
      pCol.lerp(target, k)
      if (Math.abs(pCol.r - tr) + Math.abs(pCol.g - tg) + Math.abs(pCol.b - tb) < 1e-4) pCol.setRGB(tr, tg, tb)
    }
  }

  /** Unregisters from Game.hideInCapture, called in dispose. */
  private readonly unhide: (() => void)[] = []
  dispose(): void {
    for (const off of this.unhide.splice(0)) off()
    if (this.disposed) return
    this.disposed = true
    this.zone = null
    unregisterAcrossWater(this.group)
    unregisterAcrossWater(this.posts)
    this.game.scene.remove(this.group, this.posts)
    for (const wall of this.walls) {
      this.group.remove(wall)
      wall.release()
    }
    this.posts.geometry.dispose()
    this.postMaterial.dispose()
    this.posts.dispose()
    retire(this.group, this.posts)
  }

  private placePosts(zone: HillZone): void {
    const m = this.postMatScratch
    let n = 0
    const hasInner = zone.inner > 1
    const ringCount = hasInner ? 2 : 1
    const cap = Math.floor(MAX_POSTS / ringCount)
    for (let ri = 0; ri < ringCount; ri++) {
      const r = hasInner && ri === 0 ? zone.inner : zone.outer
      const count = Math.min(cap, Math.max(8, Math.round((2 * Math.PI * r) / POST_SPACING)))
      const step = (Math.PI * 2) / count
      for (let i = 0; i < count; i++) {
        const a = i * step
        const x = zone.x + Math.cos(a) * r
        const z = zone.z + Math.sin(a) * r
        const rawH = this.ground.heightAt(x, z)
        const y = Number.isFinite(rawH) ? rawH - 0.5 : zone.yMin
        m.makeTranslation(x, y, z)
        this.posts.setMatrixAt(n++, m)
      }
    }
    this.posts.count = n
    this.posts.instanceMatrix.needsUpdate = true
  }
}

function smooth(t: number): number {
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}
