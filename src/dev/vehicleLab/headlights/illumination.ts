import * as T from 'three/webgpu'
import { abs, dot, float, normalView, positionViewDirection, uv } from 'three/tsl'

/** The same axis drives the pool on the floor and the soft light scattered on its way there. */
export function beamsFrom(origins: T.Vector3[], wide: boolean) {
  const object = new T.Group(),
    reach = 8
  object.visible = false
  const haze = new T.MeshBasicNodeMaterial({
    color: 0xbfdfff,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  })
  const distance = uv().y
  const chord = abs(dot(normalView, positionViewDirection)).pow(1.4)
  haze.opacityNode = chord.mul(float(1).sub(distance).pow(2)).mul(distance.smoothstep(0, 0.09)).mul(0.13)
  const angles = wide ? 0.28 : 0.17
  const volume = new T.CylinderGeometry(reach * Math.tan(angles), 0.012, reach, 48, 1, true).translate(
    0,
    reach / 2,
    0,
  )
  for (const p of origins) {
    const direction = new T.Vector3(-Math.sign(p.x) * 0.022, -0.13, -1).normalize()
    // A projector collimates its beam. A point-source falloff at this scale would
    // light the adjacent chine thousands of times more strongly than the floor.
    const light = new T.SpotLight(0xd7eaff, 2.8, 25, angles * 1.35, 0.82, 0)
    light.position.copy(p)
    light.target.position.copy(p).add(direction)
    const cone = new T.Mesh(volume, haze)
    cone.position.copy(p)
    cone.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), direction)
    object.add(light, light.target, cone)
  }
  return {
    object,
    dispose() {
      object.removeFromParent()
      volume.dispose()
      haze.dispose()
      for (const o of object.children) if (o instanceof T.SpotLight) o.dispose()
    },
  }
}
