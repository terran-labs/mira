import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, frontFacing, mix, normalView, positionLocal, positionViewDirection, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import type { Game } from '../../core/Game'
import { retire } from '../../core/retire'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'

// The fourth component distinguishes solid facets from ribbons so both
// markers and the hill still share one material and one vertex format.
export class Ribbons {
  private readonly positions: number[] = []
  private readonly profile: number[] = []

  band(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, start = 1, end = start, beam = 0): void {
    for (const p of [a, b, c, c, b, d]) {
      this.positions.push(p.x, p.y, p.z)
      this.profile.push(p === a || p === c ? -1 : 1, p === a || p === b ? start : end, beam, 0)
    }
  }

  facet(a: THREE.Vector3, b: THREE.Vector3, apex: THREE.Vector3, brightness: number): void {
    for (const p of [a, b, apex]) {
      this.positions.push(p.x, p.y, p.z)
      // Interpolated distance from the central ridge and the outer edge.
      this.profile.push(p.x === 0 ? 0 : 1, brightness, 0, p === apex ? 2 : 1)
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('optics', new THREE.Float32BufferAttribute(this.profile, 4))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

function material() {
  const m = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  })
  m.fog = false
  const tint = uniform(new THREE.Color()).onObjectUpdate(({ object }) => (object as Hologram).tint)
  const state = uniform(new THREE.Vector3()).onObjectUpdate(({ object }) => (object as Hologram).light)
  const spread = uniform(0).onObjectUpdate(({ object }) => (object as Hologram).beamSpread)
  const profile = attribute('optics', 'vec4')
  // Widen only the filament, without stretching its height or the diamond.
  m.positionNode = positionLocal.add(vec3(profile.x.mul(profile.z).mul(spread), 0, 0))
  const surface = Fn(() => {
    const edge = profile.x.abs()
    const grazing = float(1).sub(normalView.dot(positionViewDirection).abs()).toVar()
    const fresnel = grazing.mul(grazing)
    const rgba = vec4(0).toVar()
    If(profile.w.greaterThan(0.5), () => {
      const depth = profile.w.sub(1)
      const rim = float(1).sub(smoothstep(0, 0.13, depth))
      const spine = float(1).sub(smoothstep(0, 0.085, edge))
      const core = depth.mul(depth)
      const glass = tint.rgb.mul(tint.rgb).mul(profile.y.mul(1.95)).add(tint.mul(core.mul(2.2).add(0.38)))
      const glint = rim.mul(1.7).add(spine.mul(3.6)).add(fresnel.mul(0.65))
      // Only the outward faces contribute. Blending through the back would
      // double the highlights and make their order depend on the bearing.
      rgba.assign(vec4(glass.add(tint.add(0.85).mul(glint)), float(frontFacing).mul(core.mul(0.07).add(0.91))))
    }).Else(() => {
      const core = float(1).sub(smoothstep(0.28, 0.51, edge))
      const glint = positionLocal.y.add(positionLocal.z).mul(8).sub(state.z).sin().mul(0.13)
      const light = tint.mul(fresnel.mul(0.55).add(glint).add(1.85))
        .add(vec3(0.12, 0.17, 0.2).mul(float(1).sub(smoothstep(0, 0.32, edge))))
      const color = mix(vec3(0.003, 0.016, 0.026), light, mix(core, float(1), profile.z))
      const opacity = profile.y.mul(float(1).sub(smoothstep(0.88, 1, edge))).mul(mix(float(1), state.y.mul(core), profile.z))
      rgba.assign(vec4(color, opacity))
    })
    return rgba
  })()
  m.colorNode = surface.rgb.mul(hotExposureNode())
  m.opacityNode = surface.a.mul(state.x)
  return m
}

const shared = new WeakMap<Game, { material: THREE.MeshBasicNodeMaterial; users: number }>()

/** One actual material per scene. Each draw reads its own colour, fade, beam and phase. */
export class Hologram extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> {
  readonly tint = new THREE.Color()
  readonly light = new THREE.Vector3(1, 1, 0)
  beamSpread = 0
  private released = false

  constructor(private readonly game: Game, geometry: THREE.BufferGeometry) {
    let entry = shared.get(game)
    if (!entry) {
      entry = { material: material(), users: 0 }
      shared.set(game, entry)
    }
    super(geometry, entry.material)
    entry.users++
    this.frustumCulled = false
  }

  release(): void {
    if (this.released) return
    this.released = true
    retire(this)
    this.geometry.dispose()
    const entry = shared.get(this.game)!
    if (--entry.users === 0) {
      this.material.dispose()
      shared.delete(this.game)
    }
  }
}
