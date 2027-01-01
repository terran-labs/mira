import * as THREE from 'three/webgpu'
import { dot, exp, uniform, uv, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { hearthVisibility } from '../../sky/glacialOrbit'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'

/** Once the coals are subpixel keep just their glow, with the scene's depth and additive air.
 * This mesh lives outside the family group so hiding the performers never snuffs it out. */
export function distantEmber() {
  const gain = uniform(0)
  const material = new THREE.MeshBasicNodeMaterial({
    name: 'Distant hearth', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  applyCurve(material)
  const p = uv().sub(0.5)
  const d2 = dot(p, p)
  const core = exp(d2.mul(-420))
  const halo = exp(d2.mul(-44))
  material.colorNode = vec3(6, 1.85, 0.22).mul(core).add(vec3(1.25, 0.21, 0.018).mul(halo)).mul(gain)
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
  mesh.name = 'Distant Yeti hearth'
  mesh.frustumCulled = false
  mesh.visible = false
  mesh.rotation.x = -Math.PI / 2
  registerAcrossWater(mesh, 'above')
  return {
    mesh,
    update(camp: THREE.Vector3, camera: THREE.PerspectiveCamera, exposure: number, enabled: boolean) {
      const distance = camera.position.distanceTo(camp)
      const height = camera.position.y - camp.y
      const strength = enabled ? hearthVisibility(height, distance) : 0
      mesh.visible = strength > 0
      if (!mesh.visible) return
      const span = distance * Math.tan(camera.fov * Math.PI / 360) * 0.105
      mesh.scale.setScalar(span)
      mesh.position.copy(camp)
      // A small lift above the slope keeps the halo clear of its own snow at grazing angles.
      mesh.position.y += 1.3 + span * 0.025
      gain.value = strength / Math.max(0.01, exposure)
    },
    dispose() {
      mesh.removeFromParent()
      unregisterAcrossWater(mesh)
      mesh.geometry.dispose()
      material.dispose()
    },
  }
}
