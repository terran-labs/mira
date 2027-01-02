import { softenParticle } from '../fx/softDepth'
import * as THREE from 'three/webgpu'
import { mix, normalGeometry, positionGeometry, positionViewDirection, positionWorld, select, smoothstep, transformNormalToView, uniform, vec3, varying } from 'three/tsl'
import { surfaceOffsetNode } from '../world/water/sideOfSurface'

const PROFILE_RADIUS = 0.74
const PROFILE_CAP = 0.25
export type WaterCometMesh = THREE.Mesh<THREE.LatheGeometry, THREE.MeshBasicNodeMaterial> & { boundingSphere: THREE.Sphere }

/** A tapered glow around the flight axis. A closed profile keeps the head soft from either end. */
export class WaterComet {
  readonly geometry: THREE.LatheGeometry
  readonly material: THREE.MeshBasicNodeMaterial

  constructor() {
    const profile: THREE.Vector2[] = []
    const tailRings = 16
    for (let i = 0; i <= tailRings; i++) {
      const t = i / tailRings
      // Keep the sweep narrow and meet the cap with a level tangent.
      const eased = t * t * (3 - 2 * t)
      profile.push(new THREE.Vector2(PROFILE_RADIUS * eased ** 1.55, t - 1))
    }
    const capRings = 8
    for (let i = 1; i <= capRings; i++) {
      const angle = i / capRings * Math.PI * 0.5
      profile.push(new THREE.Vector2(i === capRings ? 0 : PROFILE_RADIUS * Math.cos(angle), Math.sin(angle) * PROFILE_CAP))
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
    const capStretch = uniform(1).onObjectUpdate(({ object }) => object?.userData.cometCapStretch ?? 1)
    // The cap can extend independently of the tail. Apply the inverse stretch to its normal.
    const axialStretch = select(positionGeometry.y.greaterThan(0), capStretch, 1)
    material.positionNode = vec3(positionGeometry.x, positionGeometry.y.mul(axialStretch), positionGeometry.z)
    const n = vec3(normalGeometry.x, normalGeometry.y.div(axialStretch), normalGeometry.z)
    const viewNormal = varying(transformNormalToView(n), 'v_cometNormal').normalize()
    // The sea shares its live wave shader. Inland water uses its local sampled surface.
    const sea = surfaceOffsetNode(positionWorld)
    const depth = mix(positionWorld.y.sub(surface.x), sea.y, sea.x.mul(surface.y))
    const submerged = smoothstep(-0.15, 0, depth).oneMinus()
    const facing = viewNormal.dot(positionViewDirection).abs().clamp(0, 1)
    const core = facing.pow(8).mul(0.33)
    const halo = facing.pow(4).mul(0.12)
    const tailFade = smoothstep(-0.90, -0.075, positionGeometry.y)
    material.opacityNode = core.add(halo).mul(tailFade).mul(submerged)
    softenParticle(material, .12)
  }

  createMesh(): WaterCometMesh {
    const mesh = Object.assign(new THREE.Mesh(this.geometry, this.material), { boundingSphere: new THREE.Sphere() })
    mesh.renderOrder = 1
    mesh.userData.rigidCurveRoot = true
    mesh.userData.glowColor = new THREE.Color()
    mesh.userData.cometSurface = new THREE.Vector2(1e6, 1)
    return mesh
  }

  setSize(mesh: WaterCometMesh, size: number, tail: number): void {
    const safeSize = Number.isFinite(size) ? Math.max(1e-3, size) : 1e-3
    const safeTail = Number.isFinite(tail) ? Math.max(1e-3, tail) : safeSize
    // Keep the nose rounded from launch, when only a short tail has formed.
    const capY = Math.max(PROFILE_CAP, 0.85 * PROFILE_RADIUS * safeSize / safeTail)
    mesh.userData.cometCapStretch = capY / PROFILE_CAP
    mesh.scale.set(safeSize, safeTail, safeSize)
    mesh.boundingSphere.center.set(0, (capY - 1) * 0.5, 0)
    mesh.boundingSphere.radius = Math.hypot(PROFILE_RADIUS, (capY + 1) * 0.5)
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
  }
}
