import { softenParticle } from '../../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { materialOpacity, normalView, normalWorld, positionViewDirection, smoothstep, vec3 } from 'three/tsl'
import { nearestImage } from '../../../../shared/wrap'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { scenery, smooth } from '../worldFauna/sculpt'
import { BELUGA_RADIUS, RING_TIMES, belugaTime, type BelugaHome } from './belugas'

/** The bright lip, clear centre and a little unevenness around the rim
 * belong to the tube. Both rings share the same fixed buffers. */
function bubbleTube(mobile: boolean): THREE.BufferGeometry {
  const g = new THREE.TorusGeometry(1, .058, 8, mobile ? 40 : 64)
  const p = g.getAttribute('position'), n = g.getAttribute('normal')
  for (let i = 0; i < p.count; i++) {
    const t = Math.atan2(p.getY(i), p.getX(i))
    const r = 1 + .019*Math.sin(3*t) + .012*Math.sin(5*t + .8)
    const bead = Math.sin(11*t + 2*Math.sin(3*t))
    const w = .078 + .009*bead
    p.setXYZ(i, r*Math.cos(t) + w*n.getX(i), r*Math.sin(t) + w*n.getY(i), .035*Math.cos(3*t) + w*n.getZ(i))
  }
  return g
}

/** No particle history. After the first half second the bubbles belong
 * to the water and the whale can swim away without carrying them. */
export class BelugaRings {
  private readonly geometry: THREE.BufferGeometry
  readonly meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>[]
  private readonly lip = new THREE.Vector3()
  private readonly axis = new THREE.Vector3(0, 0, 1)
  private readonly normal = new THREE.Vector3()

  constructor(group: THREE.Group, mobile: boolean) {
    this.geometry = bubbleTube(mobile)
    this.meshes = RING_TIMES.map(() => {
      const material = scenery(new THREE.MeshBasicNodeMaterial({
        transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }), mobile)
      // The tube rolls over on its way up. Reflect the surface on
      // the upper lip in world space, leaving water through its centre.
      const rim = smoothstep(.12, .85, normalView.dot(positionViewDirection).abs()).oneMinus()
      const silver = smoothstep(.14, .91, normalWorld.y)
      material.colorNode = vec3(.73, .91, 1).add(silver.mul(.64))
      material.opacityNode = materialOpacity.mul(rim.mul(.55).add(silver.mul(.34)).add(.055))
      softenParticle(material, .08)
      const mesh = new THREE.Mesh(this.geometry, material)
      mesh.name = 'Beluga bubble ring'
      mesh.visible = false
      registerAcrossWater(mesh, 'below')
      group.add(mesh)
      return mesh
    })
  }

  hide(): void {
    for (const mesh of this.meshes) mesh.visible = false
  }

  draw(home: BelugaHome, t: number, nose: THREE.Object3D, x: number, z: number, lift: number, strength: number): void {
    const clock = belugaTime(home, t)
    const { nx, nz, sea } = home
    const originX = nearestImage(home.x + BELUGA_RADIUS*nx, x, home.size)
    const originZ = nearestImage(home.z + BELUGA_RADIUS*nz, z, home.size)
    for (let i = 0; i < this.meshes.length; i++) {
      const mesh = this.meshes[i], age = clock - RING_TIMES[i]
      mesh.visible = age > 0 && age < 4.8 && strength > 0
      if (!mesh.visible) continue
      const spread = 1 - Math.exp(-.84*age)
      const radius = .035 + (i ? .34 : .44)*spread
      const rise = .26*age
      const drift = .13*Math.sin(1.2*age + i)*spread
      const forward = 1.78 + 1.44*spread + .18*age
      mesh.position.set(originX + nx*forward - nz*drift, sea + lift - 1.87 + rise, originZ + nz*forward + nx*drift)
      if (age < .6) {
        nose.getWorldPosition(this.lip)
        const travel = .04 + 1.44*spread + .18*age
        this.lip.x += nx*travel
        this.lip.z += nz*travel
        this.lip.y += rise
        mesh.position.lerp(this.lip, 1 - smooth(age, .06, .6))
      }
      // The ring rolls from facing the bank towards facing the surface.
      const angle = .28 + 1.11*smooth(age, .15, 4.4)
      this.normal.set(nx*Math.cos(angle), Math.sin(angle), nz*Math.cos(angle))
      mesh.quaternion.setFromUnitVectors(this.axis, this.normal)
      mesh.rotateZ(.21*age + i)
      mesh.scale.set(radius, radius*(.965 + .045*Math.sin(2*age)), radius)
      mesh.material.opacity = strength*smooth(age, 0, .14)*(1 - smooth(age, 3, 4.8))
    }
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      unregisterAcrossWater(mesh)
      mesh.removeFromParent()
      mesh.material.dispose()
    }
    this.geometry.dispose()
  }
}
