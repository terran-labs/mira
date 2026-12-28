/** The sanctuary is two instanced draws. The vault and its collision
 * segments use the same endpoints, leaving the road through it open. */
import * as T from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { applyCurve } from '../curve'
import type { ChimeSite } from './sites'

type Piece = { centre: T.Vector3; turn: T.Quaternion; radius: number; height: number }
const up = new T.Vector3(0, 1, 0)

export function stoneMaterials() {
  const dark = new T.MeshStandardNodeMaterial({ name: 'Chime court stone', color: 0x302837, roughness: .36, metalness: .36 })
  const gold = new T.MeshStandardNodeMaterial({ name: 'Chime court brass', color: 0xffc875, emissive: 0xff842c, roughness: .25 })
  applyCurve(dark, 'instance')
  applyCurve(gold, 'instance')
  return { dark, gold, dispose() { dark.dispose(); gold.dispose() } }
}

function archOf(site: ChimeSite) {
  const { stones } = site.sanctuary!
  const left = stones[0], right = stones[stones.length / 2]
  return (t: number, drop: number) => new T.Vector3().lerpVectors(left, right, t)
    .addScaledVector(up, 5.55 + 3.35 * Math.sin(t*Math.PI) - drop)
}

function span(a: T.Vector3, b: T.Vector3, radius: number): Piece {
  const axis = b.clone().sub(a), height = axis.length()
  return { centre: a.clone().lerp(b, .5), turn: new T.Quaternion().setFromUnitVectors(up, axis.normalize()), height, radius }
}

// Both passes use these exact segments. Collision needs no mesh or material.
function* vault(site: ChimeSite) {
  const arch = archOf(site)
  for (let i = 0; i < 16; i++) yield span(arch(i/16-.003,0),arch((i+1)/16+.003,0),.49)
}

export function stoneSolids(site: ChimeSite, solid: (piece: Piece) => void) {
  const turn = new T.Quaternion().setFromAxisAngle(up, site.yaw)
  for (const p of site.sanctuary!.stones) {
    const centre = new T.Vector3(p.x, p.y + (p.height-2)/2, p.z)
    solid({ centre, turn, radius: p.radius, height: p.height+2 })
  }
  for (const piece of vault(site)) solid(piece)
}

export function resonanceStones(site: ChimeSite, { dark, gold }: ReturnType<typeof stoneMaterials>) {
  const { stones } = site.sanctuary!
  const group = new T.Group()
  group.name = 'Chime Sanctuary'
  const rock: T.Matrix4[] = [], light: T.Matrix4[] = []
  const pivot = new T.Vector3(site.x, site.y, site.z)
  const yaw = new T.Quaternion().setFromAxisAngle(up, site.yaw)
  function place({ centre, turn, radius, height }: Piece, lit = false) {
    const matrix = new T.Matrix4().compose(centre.sub(pivot), turn, new T.Vector3(radius, height, radius))
    if (lit) light.push(matrix)
    else rock.push(matrix)
  }
  function beam(a: T.Vector3, b: T.Vector3, radius: number, lit = false) {
    place(span(a, b, radius), lit)
  }
  for (const p of stones) {
    const h = p.height, r = p.radius
    const at = (x: number, y: number) => new T.Vector3(x,y,0).applyQuaternion(yaw).add(p)
    const ring = (bottom: number, top: number, radius: number, lit = false, x = 0) =>
      beam(at(x,bottom), at(x,top), radius, lit)
    ring(-2, .42, r)
    ring(.42, .49, r*.94, true)
    ring(.49, .68, r*.91)
    const split = p.fork ? h*.44 : h*.86
    ring(.68, split, r*.8)
    ring(split-.25, split-.18, r*.82, true)
    ring(split-.12, split+.13, r*.92)
    if (p.fork) {
      for (const side of [-1, 1]) {
        const x = side*.57
        ring(split, h, .35, false, x)
        ring(split+.2, h-.35, .055, true, side*.235)
        for (const d of [.17,.32,.62]) ring(h-d, h-d+.064, .365, true, x)
      }
    } else {
      ring(split, h, r*.65)
      ring(h-.24, h-.12, r*.68, true)
    }
  }
  // The opening rises from opposite shoulders. Each voussoir carries
  // a narrow glowing band on its underside and a brass joint.
  for (const piece of vault(site)) place(piece)
  const arch = archOf(site)
  for (let i = 0; i < 16; i++) {
    const a = i/16, b = (i+1)/16
    beam(arch(a,.48),arch(b,.48),.073,true)
    beam(arch(a,0),arch(a+.005,0),.51,true)
  }
  const shape = new T.CylinderGeometry(1,1,1,8)
  // Keep the basalt faceted in geometry. Both materials can then use
  // the same pipeline, with smooth normals on the thin brass bands.
  const facets = shape.toNonIndexed()
  facets.computeVertexNormals()
  function instances(rows: T.Matrix4[], material: T.MeshStandardNodeMaterial) {
    const mesh = new T.InstancedMesh(material === dark ? facets : shape,material,rows.length)
    rows.forEach((matrix,i) => mesh.setMatrixAt(i,matrix))
    mesh.castShadow = material === dark
    mesh.receiveShadow = true
    group.add(mesh)
    return mesh
  }
  const meshes = [instances(rock,dark), instances(light,gold)]
  group.position.copy(pivot)
  let level = 0
  return {
    group, meshes,
    update(eye: T.Vector3, size: number, seconds: number, pulse: number, dt: number) {
      group.position.x = nearestImage(site.x, eye.x, size)
      group.position.z = nearestImage(site.z, eye.z, size)
      group.visible = group.position.distanceToSquared(eye) < 420**2
      // Reach 95 percent in half a second at any frame rate.
      level += (pulse - level) * (1 - Math.exp(-6 * dt))
      gold.emissiveIntensity = .12 + level * (.54 + .12*Math.sin(seconds*11))
    },
    dispose() {
      group.removeFromParent()
      for (const mesh of meshes) mesh.dispose()
      facets.dispose()
      shape.dispose()
    },
  }
}
