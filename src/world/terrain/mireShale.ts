import { BufferGeometry, Camera, Color, Float32BufferAttribute, Group, InstancedMesh, Matrix4, MeshStandardNodeMaterial, Scene } from 'three/webgpu'
import {
  cameraViewMatrix, dFdx, dFdy, float, mix, normalGeometry, normalViewGeometry, normalWorldGeometry,
  positionGeometry, positionView, positionWorld, sin, smoothstep, vec3, vec4, vertexColor,
} from 'three/tsl'
import { nearestImage } from '../../../shared/wrap'
import { RAMP_DECK_GROUPS, RAPIER } from '../../core/physics'
import { qualityBudget } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { applyCurve, markStaticCurveTree } from '../curve'
import { hash2, length2D } from './noise'
import type { Shale } from './mireRaceways'
import { pbrLayeredGroundSurface } from './pbrLayeredGround'
import { TERRAIN_PBR_PACKS } from './pbrTerrainPackRegistry'
import { terrainPbrPackNode, terrainPbrPackReady } from './pbrTerrainPacks'
import { ROCK_NOISE } from './rockCover'
import { shadeAt } from './seamShift'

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
  // Break the side beds into short ledges. Keep the rim collinear with
  // the coarse triangles so the wheels see the same plane at either LOD.
  if (near) {
    for (let i = edge.length - 1; i >= 0; i--) {
      const a = edge[i], b = edge[(i + 1) % edge.length]
      const n = 1 + Math.floor(Math.abs(a[0] - b[0]) * 8 + Math.abs(a[1] - b[1]) * 4)
      for (let j = n - 1; j > 0; j--) {
        edge.splice(i + 1, 0, [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n])
      }
    }
  }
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
    const relief = j && j < layers.length - 1 ? split * .024 : 0
    // Recess chips under the lip and at the ends of individual beds.
    // The top row and the two-row collision shape stay exactly in place.
    const broken = j > 0 && j < layers.length - 1 && (hash2(i, j >> 1, variant + 76) & 7) === 0
    const loss = broken ? .012 + .018 * (split + .5) : 0
    return [u + (u+.5)*relief - (u > -.2 ? loss : 0), -t + relief * 2, v * (1 + relief * 2 - loss * 2)]
  }))
  const top = rows[0], foot = rows[rows.length - 1]
  for (let i = 0; i < edge.length; i++) {
    const k = (i+1) % edge.length
    const grain = .94 + (hash2(i, 1, variant) % 13) * .01
    for (const p of [[-.48,0,0] as Point, top[i], top[k]]) vertex(p, 0xc29c83, grain)
    for (const p of [[-.48,-1,0] as Point, foot[k], foot[i]]) vertex(p, 0x5c5145, 1)
    for (let j = 1; j < rows.length; j++) {
      const a = rows[j-1], b = rows[j]
      const seam = j === 3 || j === 6 || j === 9
      const shade = !near ? 0xaf8767 : j === 1 ? 0xd8af89 : seam ? 0x664636 :
        j % 2 ? 0x956e52 : 0xb28e70
      const chip = .75 + (hash2(i, j, 16 + variant) % 50) * .01
      for (const p of [a[i],b[i],a[k],a[k],b[i],b[k]])
        vertex(p, p[1] < -.95 && p[0] < -.16 ? 0x726839 : shade, grain * chip)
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

// All three silhouettes have the same local axes. Veneers are shallow
// relief in the light only, so neither LOD changes the wheel plane.
function shaleMaterial() {
  const material = new MeshStandardNodeMaterial({roughness:.88})
  const x = positionGeometry.x, z = positionGeometry.z
  const top = smoothstep(.92, .99, normalGeometry.y)
  const reach = smoothstep(36, 104, positionView.z.negate()).oneMinus().mul(top)
  const chip = sin(z.mul(137).add(x.mul(66))).mul(.012).add(sin(z.mul(51)).mul(.021))
  const split = x.mul(5.8).add(z.mul(.73)).add(chip).add(sin(z.mul(13)).mul(.043)).toVar()
  const joint = split.fract().sub(.5).abs().toVar()
  const step = smoothstep(.022, .055, joint).oneMinus()
  // Short flakes stop at separate bedding fractures along the rim.
  const vein = z.mul(19).add(x.mul(3).mul(sin(z.mul(26)))).add(chip.mul(4))
  const exposed = smoothstep(-.35, .6, sin(z.mul(41).add(x.mul(8))).add(sin(z.mul(79)).mul(.43)))
  const lip = smoothstep(-.105, -.01, x.add(chip).add(exposed.mul(.044)))
    .mul(exposed).mul(smoothstep(.21, .46, vein.fract().sub(.5).abs()))
  const worn = smoothstep(.018, .086, z.abs().sub(.093).abs()).oneMinus()
  const crack = smoothstep(.004, .018, joint).oneMinus().mul(smoothstep(-.45, .22, sin(z.mul(14).add(x.mul(17)))))
  const relief = step.mul(-.034).sub(lip.mul(.046)).mul(reach).toVar()
  // Convert the change in bed height over a pixel to a view-space slope.
  const n = normalViewGeometry
  const rx = dFdy(positionView).cross(n), ry = n.cross(dFdx(positionView))
  const det = dFdx(positionView).dot(rx)
  const grad = rx.mul(dFdx(relief)).add(ry.mul(dFdy(relief)))
  const face = n.sub(grad.mul(det.sign()).div(det.abs().max(.000001))).normalize()
  const wear = worn.mul(.26).sub(step.mul(.24)).sub(crack.mul(.5)).sub(lip.mul(.34))
  const ground = TERRAIN_PBR_PACKS.mire.ground
  if (ground.kind !== 'layered') throw new Error('Mire shale requires the layered ground pack')
  const at = shadeAt(positionWorld).toVar()
  // The broad field spans 83 m and shifts only the tile origin. Keep the
  // fine grain and the stain on the pixel, where the driver sees them.
  const broad = fastNoise3(shadeAt(positionWorld).mul(ROCK_NOISE.broad)).toVarying()
  const mid = fastNoise3(at.mul(ROCK_NOISE.mid)).toVar()
  const fine = fastNoise3(at.mul(ROCK_NOISE.fine)).toVar()
  // The buried toe and the bottom of each bed wick water from the meadow.
  const depth = positionGeometry.y.negate().max(x.negate()).add(fine.mul(.11)).add(mid.mul(.08))
  const wet = smoothstep(.67, .94, depth).toVar()
  const tint = vertexColor().rgb.mul(vec3(.62, .69, .78)).mul(wet.mul(-.54).add(1))
    .mul(wear.mul(reach).add(1))
  // Reuse the cliff's projection, metres per tile, grain, roughness and
  // normal strength. The pack node and its fade already belong to the ground.
  const up = normalWorldGeometry.normalize().toVar()
  const stone = pbrLayeredGroundSurface(terrainPbrPackNode('mire'), ground.look, {
    p: positionWorld, pN: at, dpx: dFdx(positionWorld), dpy: dFdy(positionWorld), normal: up,
    aboveWater: float(0), big: broad, mid, fine,
    bed: float(0), bedFade: float(0), bedsDrawn: false, wallOnly: true, rich: false,
    natural: terrainPbrPackReady('mire'), wet, generated: skipInNormalsPrePass(tint, vec3(.5)),
    generatedRoughness: mix(float(.88), float(.42), wet),
  })
  const lean = vec3(stone.normalDelta).mul(stone.weight)
  const tangent = lean.sub(up.mul(up.dot(lean)))
  material.normalNode = face.add(cameraViewMatrix.mul(vec4(tangent, 0)).xyz.mul(.55)).normalize()
  material.colorNode = stone.colour
  material.roughnessNode = stone.roughness
  return material
}

export class MireShale {
  private root = new Group()
  private material = shaleMaterial()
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
