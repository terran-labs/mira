import { BufferGeometry, Camera, Color, Float32BufferAttribute, Group, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Scene } from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { RAMP_DECK_GROUPS, RAPIER } from '../../core/physics'
import { qualityBudget } from '../../core/quality'
import { applyCurve, markStaticCurveTree } from '../curve'
import { hash2, length2D } from './noise'
import type { Shale } from './mireRaceways'

type Point = [number, number, number]
const thickness = [2.4, 1.7, 2.8]
const lips = [
  [[-.08,.5], [0,.29], [-.016,.04], [.01,-.12], [-.03,-.39], [-.13,-.5]],
  [[-.15,.5], [-.06,.32], [.012,.15], [-.025,-.16], [0,-.3], [-.1,-.5]],
  [[-.04,.5], [-.02,.32], [-.06,.2], [0,-.14], [-.01,-.31], [-.18,-.5]],
]

// X runs towards the lip. The same transform and cleft perimeter feed
// Rapier and both draw distances. The beds stop at the driving face.
export function shaleMatrix(s: Shale, out: Matrix4, x = s.x, z = s.z) {
  const { dx, dz, width, length, rise } = s
  const f = thickness[s.variant] / length2D(length, rise)
  return out.set(
    dx * length, -dx * rise * f, -dz * width, x,
    rise, length * f, 0, s.foot + rise,
    dz * length, -dz * rise * f, dx * width, z,
    0, 0, 0, 1,
  )
}

export function shaleShape(variant: number, near: boolean) {
  const edge = [[-1,-.37], [-1,.4], [-.64,.46], ...lips[variant], [-.55,-.47]]
  const pos: number[] = [], rgb: number[] = []
  const colour = new Color()
  function vertex(p: Point, shade: number, value: number) {
    pos.push(...p)
    colour.setHex(shade).multiplyScalar(value)
    rgb.push(colour.r, colour.g, colour.b)
  }
  const layers = near ? [0,.06,.16,.19,.33,.47,.5,.66,.75,.79,1] : [0,1]
  const rows = layers.map((t,j) => edge.map(([u,v],i): Point => {
    const split = (hash2(i, j, variant) & 255) / 255 - .5
    const relief = j && j < layers.length - 1 ? split * .009 : 0
    return [u + (u+.5)*relief, -t + relief * 2, v * (1+relief)]
  }))
  const top = rows[0], foot = rows[rows.length - 1]
  for (let i = 0; i < edge.length; i++) {
    const k = (i+1) % edge.length
    const grain = .94 + (hash2(i, 1, variant) % 13) * .01
    for (const p of [[-.48,0,0] as Point, top[i], top[k]]) vertex(p, 0x96897a, grain)
    for (const p of [[-.48,-1,0] as Point, foot[k], foot[i]]) vertex(p, 0x5c5145, 1)
    for (let j = 1; j < rows.length; j++) {
      const a = rows[j-1], b = rows[j]
      const shade = !near ? 0x766657 : j === 1 ? 0xc3ad91 : j === 3 || j === 6 || j === 9 ? 0x493b32 :
        j % 2 ? 0x73604d : 0x8a7a69
      for (const p of [a[i],b[i],a[k],a[k],b[i],b[k]])
        vertex(p, p[1] < -.95 && p[0] < -.16 ? 0x626339 : shade, grain)
    }
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos,3))
  geo.setAttribute('color', new Float32BufferAttribute(rgb,3))
  geo.computeVertexNormals()
  return geo
}

export function shaleContact(s: Shale, shape: BufferGeometry) {
  const m = shaleMatrix(s, new Matrix4(), 0, 0)
  const vertices = (shape.getAttribute('position') as Float32BufferAttribute).clone().applyMatrix4(m)
  const indices = Uint32Array.from({length:vertices.count}, (_,i)=>i)
  return RAPIER.ColliderDesc.trimesh(vertices.array as Float32Array, indices,
    RAPIER.TriMeshFlags.MERGE_DUPLICATE_VERTICES | RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setTranslation(s.x,0,s.z).setContactSkin(.015).setCollisionGroups(RAMP_DECK_GROUPS).setFriction(.8)
}

export class MireShale {
  private root = new Group()
  private material = new MeshStandardNodeMaterial({vertexColors:true, roughness:.88})
  private batches: InstancedMesh[] = []
  private stones: {s: Shale; body: RAPIER.Collider; x: number; z: number}[] = []
  private matrix = new Matrix4()
  private lastX = Infinity
  private lastZ = Infinity
  private range = 0
  constructor(scene: Scene, private world: RAPIER.World, private camera: Camera, private size: number, slabs: Shale[]) {
    this.material.name = 'Mire shale'
    applyCurve(this.material)
    for (let i = 0; i < lips.length; i++) {
      for (const near of [false,true]) {
        const mesh = new InstancedMesh(shaleShape(i,near), this.material, slabs.length)
        mesh.name = near ? 'Shale beds' : 'Shale slab'
        mesh.receiveShadow = true
        mesh.castShadow = near
        mesh.frustumCulled = false
        this.batches.push(mesh)
        this.root.add(mesh)
      }
    }
    markStaticCurveTree(this.root)
    scene.add(this.root)
    for (const s of slabs) {
      const body = world.createCollider(shaleContact(s,this.batches[s.variant*2].geometry))
      this.stones.push({s,body,x:s.x,z:s.z})
    }
    this.update()
  }

  *precompileMeshes() { yield* this.batches }
  precompileQualityMeshes() { return this.precompileMeshes() }

  syncColliders(px: number, pz: number, others?: readonly RAPIER.RigidBody[]) {
    for(const item of this.stones){
      let x = nearestImage(item.s.x,px,this.size), z = nearestImage(item.s.z,pz,this.size)
      if (others && (Math.abs(x-px)>120 || Math.abs(z-pz)>120)) {
        for (const mover of others) {
          if (!mover.isValid()) continue
          const p = mover.translation()
          const u = nearestImage(item.s.x,p.x,this.size), v = nearestImage(item.s.z,p.z,this.size)
          if (Math.abs(u-p.x)<96 && Math.abs(v-p.z)<96) { x=u; z=v; break }
        }
      }
      if (item.x === x && item.z === z) continue
      item.x = x
      item.z = z
      item.body.setTranslation({x,y:0,z})
    }
  }

  update() {
    const eye = this.camera.position
    const range = qualityBudget().drawDistance
    if (range === this.range && Math.abs(eye.x-this.lastX)+Math.abs(eye.z-this.lastZ)<1) return
    this.range = range
    this.lastX = eye.x
    this.lastZ = eye.z
    for (const mesh of this.batches) mesh.count = 0
    for (const {s} of this.stones) {
      const x = nearestImage(s.x,eye.x,this.size), z = nearestImage(s.z,eye.z,this.size)
      const d = length2D(x-eye.x,z-eye.z)
      if (d>range+s.length) continue
      const mesh = this.batches[s.variant*2+(d<115 ? 1 : 0)]
      mesh.setMatrixAt(mesh.count++,shaleMatrix(s,this.matrix,x,z))
    }
    for (const m of this.batches) {
      m.visible = m.count>0
      if (m.visible) m.instanceMatrix.needsUpdate = true
    }
  }

  dispose() {
    for (const {body} of this.stones) if (body.isValid()) this.world.removeCollider(body,false)
    this.root.removeFromParent()
    for (const m of this.batches) {
      m.geometry.dispose()
      m.dispose()
    }
    this.material.dispose()
  }
}
