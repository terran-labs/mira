import * as THREE from 'three/webgpu'
import { mix, normalView, positionGeometry, positionViewDirection, positionWorld, smoothstep, uniform } from 'three/tsl'
import { surfaceOffsetNode } from '../world/water/sideOfSurface'

/** A tapered glow around the flight axis. A closed profile keeps the head soft from either end. */
export class WaterComet {
  readonly geometry: THREE.LatheGeometry
  readonly material: THREE.MeshBasicNodeMaterial

  constructor() {
    const radius = 0.74
    const profile: THREE.Vector2[] = []
    const tailRings = 16
    for (let i = 0; i <= tailRings; i++) {
      const t = i / tailRings
      // Keep the sweep narrow and meet the cap with a level tangent.
      const eased = t * t * (3 - 2 * t)
      profile.push(new THREE.Vector2(radius * eased ** 1.55, t - 1))
    }
    const capRings = 8
    for (let i = 1; i <= capRings; i++) {
      const angle = i / capRings * Math.PI * 0.5
      profile.push(new THREE.Vector2(i === capRings ? 0 : radius * Math.cos(angle), Math.sin(angle) * 0.25))
    }
    this.geometry = new THREE.LatheGeometry(profile, 24)
    this.geometry.computeBoundingSphere()
    const material = this.material = new THREE.MeshBasicNodeMaterial({
      name: 'gear underwater comet',
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    })
    const defaultColour = new THREE.Color(0, 1, 0)
    const defaultSurface = new THREE.Vector2(1e6, 1)
    material.colorNode = uniform(defaultColour).onObjectUpdate(({ object }) => object?.userData.glowColor ?? defaultColour)
    const surface = uniform(defaultSurface).onObjectUpdate(({ object }) => object?.userData.cometSurface ?? defaultSurface)
    // The sea shares its live wave shader. Inland water uses its local sampled surface.
    const sea = surfaceOffsetNode(positionWorld)
    const depth = mix(positionWorld.y.sub(surface.x), sea.y, sea.x.mul(surface.y))
    const submerged = smoothstep(-0.15, 0, depth).oneMinus()
    const facing = normalView.dot(positionViewDirection).abs().clamp(0, 1)
    const core = facing.pow(8).mul(0.33)
    const halo = facing.pow(4).mul(0.12)
    const tailFade = smoothstep(-0.90, -0.075, positionGeometry.y)
    material.opacityNode = core.add(halo).mul(tailFade).mul(submerged)
  }

  createMesh(): THREE.Mesh<THREE.LatheGeometry, THREE.MeshBasicNodeMaterial> {
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.renderOrder = 1
    mesh.userData.rigidCurveRoot = true
    mesh.userData.glowColor = new THREE.Color()
    mesh.userData.cometSurface = new THREE.Vector2(1e6, 1)
    return mesh
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}
