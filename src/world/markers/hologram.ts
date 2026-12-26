import * as THREE from 'three/webgpu'
import { attribute, float, mix, normalView, positionLocal, positionViewDirection, smoothstep, uniform, vec3 } from 'three/tsl'
import type { Game } from '../../core/Game'
import { retire } from '../../core/retire'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'

// The same ribbon profile works on a compass stroke, the upright filament and the hill.
// Across runs from -1 to 1. Strength fades along the ribbon independently of its rim.
export class Ribbons {
  private readonly positions: number[] = []
  private readonly profile: number[] = []

  band(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, start = 1, end = start, beam = 0): void {
    for (const p of [a, b, c, c, b, d]) {
      this.positions.push(p.x, p.y, p.z)
      this.profile.push(p === a || p === c ? -1 : 1, p === a || p === b ? start : end, beam)
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('optics', new THREE.Float32BufferAttribute(this.profile, 3))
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
  const profile = attribute('optics', 'vec3')
  const edge = profile.x.abs()
  const core = float(1).sub(smoothstep(0.29, 0.57, edge))
  const grazing = float(1).sub(normalView.dot(positionViewDirection).abs())
  const glint = positionLocal.y.add(positionLocal.z).mul(8).sub(state.z).sin().mul(0.13)
  const light = tint.mul(grazing.mul(grazing).mul(0.55).add(glint).add(1.85))
    .add(vec3(0.24, 0.32, 0.36).mul(float(1).sub(smoothstep(0, 0.32, edge))))
  // A smoky outer edge holds against snow. The shaft, unlike the strokes, has no dark outline.
  m.colorNode = mix(vec3(0.003, 0.016, 0.026), light, mix(core, float(1), profile.z)).mul(hotExposureNode())
  m.opacityNode = profile.y.mul(float(1).sub(smoothstep(0.76, 1, edge)))
    .mul(state.x).mul(mix(float(1), state.y.mul(core), profile.z))
  return m
}

const shared = new WeakMap<Game, { material: THREE.MeshBasicNodeMaterial; users: number }>()

/** One actual material per scene. Each draw reads its own colour, fade, beam and phase. */
export class Hologram extends THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> {
  readonly tint = new THREE.Color()
  readonly light = new THREE.Vector3(1, 1, 0)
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
