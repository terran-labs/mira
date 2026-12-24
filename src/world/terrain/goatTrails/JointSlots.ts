/**
 * Joint slots drawn on bare granite (#820, fissure option A; placement in slotLayout.ts). Each slot
 * is a narrow dark opening with a pale, freshly broken lip, lying on the ground as a thin draped
 * ribbon like the goat trails. Slots are tiny, so they are built only in the chunks round the
 * camera, a couple a frame, and fade out well before the terrain's coarser rings.
 *
 * A look only: no collider or ground changes. The material samples no texture (#772).
 */
import * as T from 'three/webgpu'
import { attribute, cameraPosition, float, mix, positionWorld, smoothstep, uniform } from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import { fastNoise3 } from '../../../core/shaderF16'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { goatLedgesOf } from '../../creatures/worldFauna/goatHabitat'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { LOOK_NAMES } from '../palettes'
import type { HeightSampler } from '../sampler'
import { ribbon, warmMesh } from './GoatTrails'
import { SLOT_CHUNK, slotsInChunk, type SlotWorld } from './slotLayout'

type N = any // TSL's arithmetic nodes are dynamically typed.

/** How strongly the joint slots show, 0 for none. */
export const jointSlotStrength = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.jointSlots', label: 'Joint slots in granite', default: 1, min: 0, max: 1, step: 0.05,
})
/** Slots fade out by this distance from the camera, metres. */
export const jointSlotReach = defineParam<number>({
  group: 'Terrain', scope: 'client', id: 'terrain.jointSlotReach', label: 'Joint slots seen to (m)', default: 70, min: 20, max: 140, step: 5,
})

/** How far past a slot's open edge its lip and shading reach, metres. */
const LIP = 0.22
/** Chunks built per frame at most, so walking into new rock never costs a long frame. */
const BUILDS_PER_FRAME = 2

interface Chunk { mesh: T.Mesh; key: number; cx: number; cz: number; used: number }

export class JointSlots {
  readonly group = new T.Group()
  private readonly material: T.MeshStandardNodeMaterial
  private readonly strength = uniform(1)
  private readonly reach = uniform(70)
  private chunks = new Map<number, Chunk>()
  private world: SlotWorld | undefined
  private worldData: unknown
  private frame = 0

  constructor(scene: T.Scene, private readonly sampler: HeightSampler) {
    this.group.name = 'Joint slots'
    scene.add(this.group)
    this.material = this.makeMaterial()
    this.group.add(warmMesh(this.material))
  }

  private makeMaterial(): T.MeshStandardNodeMaterial {
    const m = new T.MeshStandardNodeMaterial({
      name: 'joint slot', transparent: true, depthWrite: false, side: T.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    })
    const t: N = attribute('trail', 'vec3') // across (m, signed), wear, half open width
    const p: N = positionWorld
    const fine: N = fastNoise3(p.mul(4.3)).toVar()
    const across: N = t.x.abs()
    // The opening wanders and pinches along its length.
    const open: N = t.z.mul(float(0.75).add(fine.mul(0.35))).max(0.02)
    const slot: N = float(1).sub(smoothstep(open.mul(0.6), open, across)).toVar()
    const lip: N = float(1).sub(smoothstep(open, open.add(LIP), across)).sub(slot).max(0)
    const toEye: N = p.sub(cameraPosition).length()
    const near: N = float(1).sub(smoothstep(this.reach.mul(0.6), this.reach, toEye))
    m.colorNode = mix(mix(float(0.36), float(0.62), fine.mul(0.5).add(0.5)).toVec3(), float(0.025).toVec3(), slot)
    m.opacityNode = slot.mul(0.94).add(lip.mul(0.35)).mul(t.y.min(1)).mul(this.strength).mul(near)
    m.roughnessNode = float(0.92)
    m.metalnessNode = float(0)
    return m
  }

  private slotWorld(): SlotWorld {
    const data = this.sampler.data
    const ledges = goatLedgesOf(data), size = data.size, half = size / 2
    const roadAt = (x: number, z: number) => {
      const i = Math.round((wrapCoord(x, size) + half) / data.cell), j = Math.round((wrapCoord(z, size) + half) / data.cell)
      return data.roadDist[Math.min(data.resolution - 1, j) * data.resolution + Math.min(data.resolution - 1, i)]
    }
    return {
      seed: data.seed,
      ground: (x, z) => this.sampler.heightAt(x, z),
      shelfFloor: ledges.length ? (x, z) => {
        for (const { path, approachStart } of ledges) for (let k = 0; k < approachStart; k++) {
          const dx = x - path[4 * k], dz = z - path[4 * k + 1], r = path[4 * k + 3]
          if (dx * dx + dz * dz < r * r) return true
        }
        return false
      } : undefined,
      blocked: (x, z) => roadAt(x, z) < ROAD_FLAT_HALF + 2 || this.sampler.heightAt(x, z) < 1.5,
    }
  }

  update(camera: T.Camera): void {
    const strength = jointSlotStrength.value
    this.strength.value = strength
    this.reach.value = jointSlotReach.value
    const data = this.sampler.data
    // Granite only: the Alpine look's hillsides.
    if (data !== this.worldData) { this.clear(); this.worldData = data; this.world = LOOK_NAMES[data.settings.look] === 'alpine' ? this.slotWorld() : undefined }
    if (!(strength > 0) || !this.world) { for (const c of this.chunks.values()) c.mesh.visible = false; return }
    this.frame++
    const size = data.size, chunks = Math.max(1, Math.round(size / SLOT_CHUNK))
    const eye = camera.getWorldPosition(scratch)
    const ex = wrapCoord(eye.x, size), ez = wrapCoord(eye.z, size)
    const reach = jointSlotReach.value + SLOT_CHUNK * 0.75
    let built = 0
    const ccx = Math.floor(ex / SLOT_CHUNK), ccz = Math.floor(ez / SLOT_CHUNK), r = Math.ceil(reach / SLOT_CHUNK)
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      // Chunks are keyed by their place in the tile, so the same ground always has the same slots.
      const cx = ((ccx + dx) % chunks + chunks) % chunks, cz = ((ccz + dz) % chunks + chunks) % chunks
      const mx = (cx + 0.5) * SLOT_CHUNK, mz = (cz + 0.5) * SLOT_CHUNK
      const wx = nearestImage(wrapCoord(mx, size), eye.x, size), wz = nearestImage(wrapCoord(mz, size), eye.z, size)
      if (Math.hypot(wx - eye.x, wz - eye.z) > reach) continue
      const key = cz * chunks + cx
      let c = this.chunks.get(key)
      if (!c) {
        if (built >= BUILDS_PER_FRAME) continue
        built++
        const ox = Math.floor(wrapCoord(mx, size) / SLOT_CHUNK), oz = Math.floor(wrapCoord(mz, size) / SLOT_CHUNK)
        const lines = slotsInChunk(this.world, ox, oz)
        const mesh = new T.Mesh(lines.length ? ribbon(lines, this.world.ground, LIP + 0.05, 0.035) : new T.BufferGeometry(), this.material)
        mesh.name = 'joint slots'
        mesh.receiveShadow = true
        registerAcrossWater(mesh, 'above')
        this.group.add(mesh)
        c = { mesh, key, cx: (ox + 0.5) * SLOT_CHUNK, cz: (oz + 0.5) * SLOT_CHUNK, used: 0 }
        this.chunks.set(key, c)
      }
      c.used = this.frame
      c.mesh.position.set(nearestImage(c.cx, eye.x, size) - c.cx, 0, nearestImage(c.cz, eye.z, size) - c.cz)
      c.mesh.visible = (c.mesh.geometry.index?.count ?? 0) > 0
    }
    // Chunks left behind are dropped after a few seconds out of reach.
    for (const c of this.chunks.values()) {
      if (c.used === this.frame) continue
      c.mesh.visible = false
      if (this.frame - c.used > 240) this.drop(c)
    }
  }

  private drop(c: Chunk): void {
    unregisterAcrossWater(c.mesh)
    c.mesh.geometry.dispose()
    this.group.remove(c.mesh)
    this.chunks.delete(c.key)
  }

  private clear(): void {
    for (const c of [...this.chunks.values()]) this.drop(c)
  }

  /** Triangles in the chunks built now, for the performance standard and captures. */
  triangles(): number {
    let n = 0
    for (const c of this.chunks.values()) n += (c.mesh.geometry.index?.count ?? 0) / 3
    return n
  }

  dispose(): void {
    this.clear()
    for (const child of [...this.group.children]) if (child instanceof T.Mesh) child.geometry.dispose()
    this.material.dispose()
    this.group.removeFromParent()
  }
}

const scratch = new T.Vector3()
