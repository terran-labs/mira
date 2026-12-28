/** The sanctuary is two draws, stone and brass, in the drums' own shader (look.ts). The vault and
 * its collision segments use the same endpoints, leaving the road through it open. */
import * as T from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import type { SliceStep } from '../../core/sliced'
import { STONE_UV, createPlateDraw } from './look'
import type { ChimeSite } from './sites'

type Piece = { centre: T.Vector3; turn: T.Quaternion; radius: number; height: number }
const up = new T.Vector3(0, 1, 0)

const STONE = new T.Color(0x302837), BRASS = new T.Color(0xffc875), BRASS_LIGHT = new T.Color(0xff842c)

/** `shape` once for each row, as one geometry with the drums' attributes. A few rows a step: a far court is made during play. */
function* baked(shape: T.BufferGeometry, rows: readonly T.Matrix4[]): Generator<SliceStep, T.BufferGeometry> {
  const from = shape.getAttribute('position'), normals = shape.getAttribute('normal'), index = shape.getIndex()
  const n = from.count, corners = index?.count ?? n, total = n * rows.length
  const position = new Float32Array(total * 3), normal = new Float32Array(total * 3), order: number[] = []
  const v = new T.Vector3(), turn = new T.Matrix3()
  for (const [r, matrix] of rows.entries()) {
    if (r % 8 === 0) yield
    turn.getNormalMatrix(matrix)
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(from, i).applyMatrix4(matrix).toArray(position, (r*n + i) * 3)
      v.fromBufferAttribute(normals, i).applyMatrix3(turn).normalize().toArray(normal, (r*n + i) * 3)
    }
    for (let i = 0; i < corners; i++) order.push(r*n + (index ? index.getX(i) : i))
  }
  yield
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(position, 3))
  geometry.setAttribute('normal', new T.BufferAttribute(normal, 3))
  geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(total * 2).fill(STONE_UV), 2))
  geometry.setIndex(order)
  geometry.computeBoundingSphere()
  return geometry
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

export type ChimeCourt = ReturnType<typeof resonanceStones> extends Generator<unknown, infer C> ? C : never

/** `material` is the drums' (look.ts), with the planet's curve in it. */
export function* resonanceStones(site: ChimeSite, material: T.Material) {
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
  // Keep the basalt faceted in geometry. Both can then use the same
  // pipeline, with smooth normals on the thin brass bands.
  const facets = shape.toNonIndexed()
  facets.computeVertexNormals()
  function drawn(name: string, geometry: T.BufferGeometry, colour: T.Color, roughness: number, metalness: number) {
    const mesh = new T.Mesh(geometry, material), look = createPlateDraw()
    mesh.name = name
    look.skin.set(colour.r, colour.g, colour.b, roughness)
    look.shine.w = metalness
    mesh.userData.chime = look
    mesh.receiveShadow = true
    group.add(mesh)
    return { mesh, look }
  }
  const stone = drawn('chime-court-stone', yield* baked(facets, rock), STONE, .36, .36)
  const brass = drawn('chime-court-brass', yield* baked(shape, light), BRASS, .25, 0)
  stone.mesh.castShadow = true
  facets.dispose()
  shape.dispose()
  const meshes = [stone.mesh, brass.mesh]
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
      const glow = .12 + level * (.54 + .12*Math.sin(seconds*11)), { shine } = brass.look
      shine.x = BRASS_LIGHT.r * glow
      shine.y = BRASS_LIGHT.g * glow
      shine.z = BRASS_LIGHT.b * glow
    },
    dispose() {
      group.removeFromParent()
      for (const mesh of meshes) {
        retire(mesh)
        mesh.geometry.dispose()
      }
    },
  }
}
