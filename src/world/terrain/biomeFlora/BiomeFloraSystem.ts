import * as T from 'three/webgpu'
import type { System } from '../../../core/Game'
import { effectiveSubsystemCeiling } from '../../../core/captureLimits'
import type { RAPIER } from '../../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../../core/quality'
import { viewState } from '../../../core/renderOptions'
import { shadowQuality } from '../../sky/skyParams'
import { terminatorLive } from '../../sky/terminator'
import type { HeightSampler } from '../sampler'
import { desertAtlas, SIZE } from './biomeFloraAtlas'
import { BiomeFloraForest, emptyStats } from './biomeFloraForest'
import { desertSurface } from './biomeFloraMaterial'
import { buildDesertFloraLayout, LOOK_DESERT, type DesertFloraLayout } from './desertLayout'

export { LOOK_DESERT } from './desertLayout'

/** Keep the existing terrain hooks. Mesh LODs need no renderer for baking
 * and all four species are scenery, including the largest trunks. */
export class BiomeFloraSystem implements System {
  readonly group = new T.Group()
  private resources?: {
    atlas: ReturnType<typeof desertAtlas>
    surface: ReturnType<typeof desertSurface>
    forest: BiomeFloraForest
    mobile: boolean
  }
  private shell?: Element | null
  private currentLayout: DesertFloraLayout = { sites: [], groves: [] }
  private pending = false
  private drawDistance = 1800
  private readonly projection = new T.Matrix4()
  private readonly frustum = new T.Frustum()
  private readonly previous = new T.Matrix4()
  private dirty = true
  private shadows = false

  constructor(
    scene: T.Scene,
    _world: RAPIER.World | undefined,
    private readonly sampler: HeightSampler,
    private readonly camera: T.Camera,
    private readonly liquidTop?: (x: number, z: number) => number,
    private readonly wet?: (x: number, z: number) => boolean,
  ) {
    this.group.name = 'biome-flora'
    scene.add(this.group)
    this.rebuild()
  }

  get active() { return !!this.resources }
  get plantCount() { return this.currentLayout.sites.length }
  get atlasInfo() {
    return this.resources ? { width: SIZE, height: SIZE, bytes: this.resources.atlas.bytes } : null
  }
  get materialHandle() { return this.resources?.surface.mat }
  layout() { return this.currentLayout }
  stats() { return this.resources?.forest.stats ?? emptyStats() }
  colliderCount() { return 0 }
  setRenderer(_renderer: () => T.WebGPURenderer | undefined): void {}
  syncColliders(_px: number, _pz: number): void {}

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(300, Math.min(effectiveSubsystemCeiling(2000), metres))
    this.dirty = true
  }

  rebuild(): void {
    this.release()
    this.pending = this.sampler.data.settings.look === LOOK_DESERT
  }

  private plant(mobile: boolean) {
    this.pending = false
    const { data } = this.sampler
    this.currentLayout = buildDesertFloraLayout(data, this.sampler, this.liquidTop, this.wet)
    if (!this.plantCount) return
    const atlas = desertAtlas(802)
    const surface = desertSurface(atlas.atlas, mobile)
    const forest = new BiomeFloraForest(this.group, this.currentLayout.sites, data.size, surface.mat)
    this.resources = { atlas, surface, forest, mobile }
    this.dirty = true
  }

  update(dt: number): void {
    if (!this.pending && !this.resources) return
    // A Desert can be selected behind the galaxy before the first drive.
    if (typeof document !== 'undefined') {
      this.shell ??= document.querySelector('.mira-shell')
      if (viewState(this.shell?.classList) !== 'playing') {
        if (this.resources) this.rebuild()
        return
      }
    }
    const mobile = resolvedQualityProfile() === 'mobile' || qualityLevel.value <= 2
    if (this.resources && this.resources.mobile !== mobile) this.rebuild()
    if (this.pending) this.plant(mobile)
    if (!this.resources) return
    const { surface, forest } = this.resources
    if (dt > 0) surface.daylight.value = T.MathUtils.smoothstep(terminatorLive.sun[1], -.055, .24)

    const shadows = shadowQuality.value > 0
    this.camera.updateMatrixWorld()
    this.projection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    if (!this.dirty && shadows === this.shadows && this.projection.equals(this.previous)) return
    this.previous.copy(this.projection)
    this.shadows = shadows
    this.dirty = false
    this.frustum.setFromProjectionMatrix(this.projection, this.camera.coordinateSystem)
    forest.update(this.camera.position, this.frustum, this.drawDistance, mobile, shadows)
  }

  private release() {
    this.resources?.forest.dispose()
    this.resources?.surface.mat.dispose()
    this.resources?.atlas.atlas.dispose()
    this.resources = undefined
    this.currentLayout = { sites: [], groves: [] }
  }

  dispose(): void {
    this.pending = false
    this.release()
    this.group.removeFromParent()
  }
}
