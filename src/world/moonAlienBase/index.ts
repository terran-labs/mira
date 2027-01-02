import { GreetingReply } from '../creatures/greeting'
import { Vector3, type Camera, type Scene } from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import type { System } from '../../core/Game'
import { drain, type SliceStep } from '../../core/sliced'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { sameValue, type GroundTiles } from '../terrain/groundTiles'
import type { HeightSampler, Vec3Like } from '../terrain/sampler'
import { alienMark, alienSiteSteps, GROUND_ASKED } from './site'
import { sculpture } from './sculpture'
import { Flight } from './flight'
import { Resonance } from './sound'

export function buildAlienBase(scene: Scene, world: RAPIER.World, ground: HeightSampler, camera: Camera, stone?: Vec3Like | null) {
  return drain(alienBaseSteps(scene, world, ground, camera, stone))
}

/**
 * The base of this ground. After a stroke that is `old` itself where it would stand at the same place on ground that did not move: made
 * again, its craft began their flight anew at every stroke anywhere on the Moon, and the picture stood still for it (#1557). The place
 * is looked for all the same, so everybody finds the base where somebody who joins later does.
 */
export function* alienBaseSteps(scene: Scene, world: RAPIER.World, ground: HeightSampler, camera: Camera, stone?: Vec3Like | null,
  old?: MoonAlienBase, changed?: GroundTiles | null): Generator<SliceStep, MoonAlienBase | undefined> {
  const site = yield* alienSiteSteps(ground, stone)
  if (!site) return undefined
  if (old && changed && sameValue(site, old.site) && !changed.touches(site.x, site.z, GROUND_ASKED)) return old
  return new MoonAlienBase(scene, world, ground, camera, site)
}

export class MoonAlienBase implements System {
  readonly art
  readonly mark
  readonly obstacles
  readonly flight = new Flight()
  private readonly greeting = new GreetingReply('craft')
  private collider: RAPIER.Collider
  private player = new Vector3(0, 0, 1e6)
  private sound?: Resonance
  private reply = false
  drawDistance = 1600

  constructor(scene: Scene, private world: RAPIER.World, private ground: HeightSampler,
    private camera: Camera, readonly site: Vec3Like) {
    const { x, y, z } = site
    this.mark = alienMark(site)
    const art = this.art = sculpture(this.height)
    art.root.position.set(x, y, z)
    this.obstacles = art.feet.map(p => ({ ...p, x: p.x + x, topY: p.topY + y, z: p.z + z }))
    const solid = art.solid
    const shape = RAPIER.ColliderDesc.trimesh(solid.getAttribute('position').array as Float32Array,
      new Uint32Array(solid.index!.array), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setTranslation(x, y, z).setFriction(.9).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    this.collider = world.createCollider(shape)
    scene.add(art.root)
    this.update(0)
  }

  private height = (x: number, z: number) =>
    this.ground.heightAt(this.site.x + x, this.site.z + z) - this.site.y

  syncColliders(p: Vec3Like) {
    const { x, y, z } = this.site, { size } = this.ground.data
    this.player.set(wrapDelta(x, p.x, size), p.y - y, wrapDelta(z, p.z, size))
    const cx = nearestImage(x, p.x, size), cz = nearestImage(z, p.z, size)
    const at = this.collider.translation()
    if (Math.abs(cx - at.x) > 1 || Math.abs(cz - at.z) > 1) this.collider.setTranslation({ x: cx, y, z: cz })
  }

  update(dt: number) {
    const { root } = this.art, { size } = this.ground.data
    const { x, y, z } = this.site, eye = this.camera.position
    root.position.set(nearestImage(x, eye.x, size), y, nearestImage(z, eye.z, size))
    const distance = root.position.distanceTo(eye)
    root.visible = distance < this.drawDistance
    const fov = 'fov' in this.camera ? Number(this.camera.fov) : 80
    this.art.detail(dt, distance, fov, this.drawDistance)
    this.greeting.sample(this.flight.time, this.site, size, this.flight.strength > 0)
    if (this.greeting.began) this.flight.wave(this.greeting.x - x, this.greeting.z - z)
    if (this.flight.step(dt, this.player, this.height)) this.reply = true
    if (root.visible) this.art.animate(this.flight, this.player)
  }

  listen(ctx: AudioContext, music: GainNode, gain: number) {
    const position = this.art.root.position
    const range = this.camera.position.distanceTo(position)
    const answer = this.reply
    this.reply = false
    if (range >= 155 || gain <= 0) return this.silence()
    if (this.sound && this.sound.bus !== music) this.silence()
    this.sound ??= new Resonance(ctx, music)
    this.sound.update(position, this.flight, gain * Math.min(1, (155 - range) / 65), answer)
  }

  silence() { this.sound?.dispose(); this.sound = undefined }
  precompileMeshes() { return this.art.meshes }
  precompileQualityMeshes() { return this.art.meshes }
  dispose() {
    this.silence()
    if (this.collider.isValid()) this.world.removeCollider(this.collider, true)
    this.art.dispose()
  }
}
