import * as T from 'three/webgpu'
import { abs, cameraPosition, float, mix, modelWorldMatrixInverse, sin, smoothstep, uniform, uv, vec3, vec4 } from 'three/tsl'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { attachFollowingWaterHalf, weighWaterHalf } from '../../world/water/sideOfSurface'
import { mergeStatic } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import { REY_BOARD_CAMBER } from './boardContact'
import { loft } from './sculptGeometry'

export const BOARD_REZ_SECONDS = .32
const PORT_Y = -.092

/** One packed draw, on the forward quadrant of the belt clear of the grapple dock. */
function baton() {
  const dock = new T.Group()
  dock.name = 'rey-board-baton'
  dock.position.set(.157, .04, -.092)
  dock.rotation.set(.26, 0, .21)
  const frame = setRole(new T.MeshStandardMaterial({ color: 0x243041, metalness: .55, roughness: .4 }), 'trim')
  const shell = setRole(new T.MeshStandardMaterial({ color: 0xf2e5cf, metalness: .18, roughness: .32 }), 'trim')
  const trim = setRole(new T.MeshStandardMaterial({ color: 0xb59a79, metalness: .62, roughness: .34 }), 'trim')
  const ring = setRole(new T.MeshStandardMaterial(), 'glow')
  const band = (material: T.Material, ...rows: [number, number][]) =>
    dock.add(new T.Mesh(loft(rows.map(([y, r]) => [y, r, r]), 12), material))
  // Recessed lens, stepped collar, ceramic sleeve and narrow charge windows.
  band(ring, [PORT_Y, 0], [PORT_Y, .017])
  band(frame, [PORT_Y, .017], [-.096, .021], [-.096, .027], [-.089, .032])
  band(ring, [-.089, .032], [-.078, .032])
  band(shell, [-.078, .032], [-.071, .036], [-.051, .036], [-.047, .031])
  band(trim, [-.047, .031], [-.042, .031])
  band(frame, [-.042, .031], [.037, .031])
  band(ring, [.037, .031], [.044, .031])
  band(shell, [.044, .031], [.05, .035], [.07, .035], [.078, .028])
  band(trim, [.078, .028], [.081, .025], [.081, 0])
  dock.add(new T.Mesh(new T.BoxGeometry(.05, .05, .05).translate(-.028, 0, .026), frame))
  for (const angle of [-1.24, -.52, .2]) {
    dock.add(new T.Mesh(new T.BoxGeometry(.004, .057, .006).translate(.031, 0, 0).rotateY(-angle), ring))
  }
  mergeStatic(dock)
  return { dock, shell, trim, ring }
}

/** A camera-facing ribbon curved out from the hip. Its leading point reaches
 * the camber before the first deck cell lights. Reversing retraces the arc. */
function transferArc() {
  const port = uniform(new T.Vector3(.16, .8, -.1))
  const phase = uniform(0)
  const along = uv().y.mul(smoothstep(0, .14, phase))
  const target = vec3(0, REY_BOARD_CAMBER, 0)
  const bend = vec3(port.x, 0, port.z).mul(1.55)
  const path = mix(port, target, along).add(bend.mul(along.mul(along.oneMinus()).mul(4)))
  const tangent = target.sub(port).add(bend.mul(float(4).sub(along.mul(8))))
  const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz
  const side = tangent.cross(eye.sub(path))
  const across = uv().x.mul(2).sub(1)
  const twist = sin(uv().y.mul(17).sub(phase.mul(31))).mul(sin(uv().y.mul(Math.PI)))
  const core = smoothstep(.04, .17, abs(across.sub(twist.mul(.17)))).oneMinus()
  const filament = smoothstep(.01, .09, abs(across.add(twist.mul(.46)))).oneMinus()
  const halo = smoothstep(0, .98, abs(across)).oneMinus().pow(2)
  const power = smoothstep(0, .06, phase).mul(smoothstep(.32, .72, phase).oneMinus())

  const material = new T.MeshBasicNodeMaterial()
  material.name = 'rey-board-arc'
  material.userData.cloudedTransparency = true
  material.transparent = true
  material.depthWrite = false
  material.side = T.DoubleSide
  material.forceSinglePass = true
  material.positionNode = path.add(side.div(side.length().max(.0001)).mul(across.mul(.059)))
  material.colorNode = mix(vec3(.02, 1.8, 3.6), vec3(1.4, 5, 6), core)
  material.opacityNode = core.add(filament.mul(.62)).add(halo.mul(.65)).mul(power).clamp(0, 1)
  fadeGlowWithWater(material, 'alpha')
  weighWaterHalf(material)
  const mesh = new T.Mesh(new T.PlaneGeometry(1, 1, 1, 20), material)
  mesh.name = material.name
  mesh.visible = false
  mesh.renderOrder = 3
  // Vertex positions follow the port, including during an overhead glider swing.
  mesh.geometry.boundingSphere = new T.Sphere(new T.Vector3(), 3)
  const detach = attachFollowingWaterHalf(mesh, mesh.geometry.boundingSphere.radius)
  return { mesh, port, phase, detach }
}

export class BoardEmitter {
  readonly baton = baton()
  readonly arc = transferArc()

  update(amount: number, time: number, tint: T.Color): void {
    const { ring } = this.baton
    const charge = 1 - amount * (.86 + .045 * Math.sin(time * 4))
    ring.color.copy(tint).multiplyScalar(charge)
    ring.emissive.copy(ring.color).multiplyScalar(1.7)
    this.arc.phase.value = amount
    this.arc.mesh.visible = this.baton.dock.visible && amount > 0 && amount < .72
  }

  /** Called after posing both the pelvis and board, including bank and overhead swing. */
  align(board: T.Group): void {
    const { port, mesh } = this.arc
    if (!mesh.visible) return
    const start = this.baton.dock.localToWorld(port.value.set(0, PORT_Y, 0))
    board.worldToLocal(start)
    if (!Number.isFinite(start.lengthSq())) {
      start.set(0, 0, 0)
      mesh.visible = false
    }
  }

  dispose(): void {
    const { mesh, detach } = this.arc
    detach()
    mesh.removeFromParent()
    mesh.geometry.dispose()
    mesh.material.dispose()
    const { dock } = this.baton
    dock.removeFromParent()
    dock.traverse(part => {
      if (part instanceof T.Mesh) {
        part.geometry.dispose()
        part.material.dispose()
      }
    })
  }
}
