/**
 * #828: Water bed 1x1 stand-in (`NO_BED` in src/world/water/bed.ts) must use LinearFilter +
 * RepeatWrapping + generateMipmaps = false so Three.js WebGPU compiles hardware-filtered
 * textureSampleLevel() / textureSample() instead of unfiltered integer textureLoad() across all
 * five readers when shaders compile before setBed() attaches the live world bed heightmap.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { NO_BED } from '../../src/world/water/bed'
import { createWaterSurface } from '../../src/world/water/surface'
import { beyondSurfaceNode, setWaterSplitBed } from '../../src/world/water/sideOfSurface'
import { createLavaMaterial } from '../../src/fx/material'
import { LavaAmbient } from '../../src/fx/LavaAmbient'

const saved = params.snapshot('all')
afterAll(() => {
  setWaterSplitBed(null)
  params.applySnapshot(saved)
})

interface BuiltWgsl {
  vertex: string
  fragment: string
  bedBindingNames: string[]
}

function buildWgslWithBedBindings(mesh: T.Object3D): BuiltWgsl {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  scene.add(mesh)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
      getBindings(): Array<{ bindings: Array<{ name: string; texture?: unknown; isSampledTexture?: boolean }> }>
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([])
    b.build()
    const bedBindingNames = b.getBindings()
      .flatMap((group) => group.bindings)
      .filter((binding) => binding.texture === NO_BED && binding.isSampledTexture)
      .map((binding) => binding.name)
    return { vertex: b.vertexShader, fragment: b.fragmentShader, bedBindingNames }
  } finally {
    scene.remove(mesh)
  }
}

function assertBedFiltered(built: BuiltWgsl, stages: readonly ('vertex' | 'fragment')[], label: string): void {
  expect(built.bedBindingNames.length, `${label}: NO_BED binding found`).toBeGreaterThanOrEqual(1)
  for (const stage of stages) {
    const code = built[stage]
    const stageNames = built.bedBindingNames.filter((name) => code.includes(`var ${name} : texture_`))
    expect(stageNames.length, `${label} (${stage}): NO_BED binding declared in stage`).toBeGreaterThanOrEqual(1)
    for (const name of stageNames) {
      expect(code, `${label} (${stage}): ${name} must not compile to textureLoad`).not.toContain(`textureLoad( ${name},`)
      expect(code, `${label} (${stage}): ${name} must have a sampler`).toContain(`var ${name}_sampler : sampler`)
      expect(code, `${label} (${stage}): ${name} must use filtered textureSample/textureSampleLevel`).toMatch(
        new RegExp(`textureSample(?:Level)?\\(\\s*${name},\\s*${name}_sampler,`),
      )
    }
  }
}

function makeWaterGeo(): T.BufferGeometry {
  const geo = new T.PlaneGeometry(20, 20, 2, 2)
  geo.rotateX(-Math.PI / 2)
  const count = geo.attributes.position.count
  geo.setAttribute('confluence', new T.BufferAttribute(new Float32Array(count * 2), 2))
  geo.setAttribute('churn', new T.BufferAttribute(new Float32Array(count), 1))
  geo.setAttribute('flowSpeed', new T.BufferAttribute(new Float32Array(count), 1))
  geo.setAttribute('slope', new T.BufferAttribute(new Float32Array(count), 1))
  geo.setAttribute('edge', new T.BufferAttribute(new Float32Array(count), 1))
  return geo
}

function makeLavaGeo(): T.BufferGeometry {
  const geo = new T.PlaneGeometry(20, 20, 2, 2)
  geo.rotateX(-Math.PI / 2)
  const count = geo.attributes.position.count
  geo.setAttribute('flowDir', new T.BufferAttribute(new Float32Array(count * 2), 2))
  geo.setAttribute('edge', new T.BufferAttribute(new Float32Array(count), 1))
  geo.setAttribute('confluence', new T.BufferAttribute(new Float32Array(count * 2), 2))
  return geo
}

describe('NO_BED stand-in filtering across all five readers (#828)', () => {
  it('initializes NO_BED with LinearFilter, RepeatWrapping, and generateMipmaps = false', () => {
    expect(NO_BED.magFilter).toBe(T.LinearFilter)
    expect(NO_BED.minFilter).toBe(T.LinearFilter)
    expect(NO_BED.wrapS).toBe(T.RepeatWrapping)
    expect(NO_BED.wrapT).toBe(T.RepeatWrapping)
    expect(NO_BED.generateMipmaps).toBe(false)
  })

  it('1. water surface (src/world/water/surface.ts) compiles bedMap with filtered textureSampleLevel before setBed()', () => {
    params.set(qualityProfile.def.id, 2)
    const geo = makeWaterGeo()
    const sea = createWaterSurface('sea')
    const mesh = new T.Mesh(geo, sea.material)
    try {
      assertBedFiltered(buildWgslWithBedBindings(mesh), ['vertex', 'fragment'], 'water/surface.ts')
    } finally {
      sea.material.dispose()
      geo.dispose()
    }
  })

  it('2. mobile sea (src/world/water/mobileSea.ts) compiles bedMap with filtered textureSampleLevel before setBed()', () => {
    params.set(qualityProfile.def.id, 1)
    const geo = makeWaterGeo()
    const sea = createWaterSurface('sea')
    const mesh = new T.Mesh(geo, sea.material)
    try {
      assertBedFiltered(buildWgslWithBedBindings(mesh), ['vertex', 'fragment'], 'water/mobileSea.ts')
    } finally {
      sea.material.dispose()
      geo.dispose()
    }
  })

  it('3. split surface (src/world/water/sideOfSurface.ts) compiles splitBedMap with filtered textureSampleLevel before setWaterSplitBed()', () => {
    setWaterSplitBed(null)
    const geo = new T.PlaneGeometry(1, 1)
    const mat = new T.MeshBasicNodeMaterial()
    mat.colorNode = vec3(beyondSurfaceNode(positionWorld))
    const mesh = new T.Mesh(geo, mat)
    try {
      assertBedFiltered(buildWgslWithBedBindings(mesh), ['fragment'], 'water/sideOfSurface.ts')
    } finally {
      mat.dispose()
      geo.dispose()
    }
  })

  it('4. fx lava material (src/fx/material.ts) compiles bedMap with filtered textureSample/textureSampleLevel before setBed()', () => {
    const geo = makeLavaGeo()
    const lava = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    const mesh = new T.Mesh(geo, lava.material)
    try {
      assertBedFiltered(buildWgslWithBedBindings(mesh), ['vertex', 'fragment'], 'fx/material.ts')
    } finally {
      lava.material.dispose()
      geo.dispose()
    }
  })

  it('5. lava particles (src/fx/lavaParticleMaterials.ts) compile bedMap with filtered textureSampleLevel before setBed()', () => {
    const scene = new T.Scene()
    const ambient = new LavaAmbient(scene)
    ambient.prepareBatches(true)
    try {
      for (const [name, mesh] of [['flame', ambient.flames], ['embers', ambient.glow], ['smoke', ambient.smoke]] as const) {
        assertBedFiltered(buildWgslWithBedBindings(mesh), ['vertex'], `fx/lavaParticleMaterials.ts (${name})`)
      }
    } finally {
      ambient.dispose()
    }
  })
})
