/**
 * #728: Instanced materials never apply `instanceColor` twice.
 *
 * In Three.js 0.187, `NodeMaterial.setupDiffuseColor` multiplies `colorNode` by `instanceColor`
 * automatically whenever the `InstancedMesh` has an `instanceColor` attribute. Reading
 * `instanceColor` inside `colorNode` as well squares every instance colour (blowing out bright
 * HDR particles like embers and crushing sub-1 colours like fumes and crystal collars).
 *
 * Invariants held:
 *  1. Compiled WGSL for LavaBankEmbers (embers + fumes), cavernCrystals, and headlight cones
 *     references `vInstanceColor` strictly once in `DiffuseColor` (zero on cones, which carry
 *     their own `coneColour` attribute) and at most once in `EmissiveColor`.
 *  2. Across all of `src/`, no TSL material imports `instanceColor` into a `colorNode` or binds
 *     `attribute('instanceColor', ...)`. The files in `READS_INSTANCE_COLOR` may read it, each for
 *     the reason given there and each held by a compiled check here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { WGSLNodeBuilder } from 'three/webgpu'
import { LavaBankEmbers } from '../../src/world/terrain/LavaBankEmbers'
import { createCavernCrystalMaterial } from '../../src/world/terrain/caves/cavernCrystals'
import { createConeBatch, createConeHaze } from '../../src/vehicles/effects/cones'
import { createPulseGlowMaterial } from '../../src/gear/pulse'
import { desertSurface } from '../../src/world/terrain/biomeFlora/biomeFloraMaterial'
import { grow } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { createGlacialFloraAtlas } from '../../src/world/terrain/glacialFlora/glacialAtlas'
import { createGlacialFloraMaterial } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import { buildGlacialVariants } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { buildStages } from '../lib/shaderScope'

/** The files that may import TSL's `instanceColor`. */
const READS_INSTANCE_COLOR = [
  // Reads it inside emissiveNode only, which nothing multiplies by it.
  'world/terrain/caves/cavernCrystals.ts',
  // The instance colour is the ground's: the body is divided by it first, so the one multiplication gives the plant its own colour back (#1056).
  'world/terrain/glacialFlora/glacialMaterial.ts',
]

function compileFragmentWgsl(mesh: T.Mesh): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sun = new T.DirectionalLight(0xffffff, 1)
  scene.add(mesh, sun)
  try {
    const b = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sun])
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
  }
}

function countOccurrences(text: string, token: string): number {
  let count = 0
  let idx = 0
  while ((idx = text.indexOf(token, idx)) !== -1) {
    count++
    idx += token.length
  }
  return count
}

function statementFor(wgsl: string, target: 'DiffuseColor' | 'EmissiveColor'): string {
  const match = wgsl.match(new RegExp(`\\b${target}\\s*=\\s*[^;]+;`))
  return match ? match[0] : ''
}

function walkTs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walkTs(full, out)
    else if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

describe('instanced material instanceColor applied at most once (#728)', () => {
  it('applies vInstanceColor strictly once in LavaBankEmbers (embers and fumes) compiled WGSL', () => {
    const parent = new T.Group()
    const fx = new LavaBankEmbers(parent)
    try {
      for (const [label, mesh] of [['embers', fx.embers], ['fumes', fx.fumes]] as const) {
        expect(mesh.instanceColor, `${label} carries instanceColor`).toBeTruthy()
        const frag = compileFragmentWgsl(mesh)
        const diffuse = statementFor(frag, 'DiffuseColor')
        expect(diffuse, `${label} DiffuseColor statement`).toBeTruthy()
        expect(countOccurrences(diffuse, 'vInstanceColor'), `${label}: vInstanceColor in DiffuseColor`).toBe(1)
      }
    } finally {
      fx.dispose()
    }
  })

  it('applies vInstanceColor strictly once in DiffuseColor and EmissiveColor of cavernCrystals compiled WGSL', () => {
    const geo = new T.BoxGeometry(1, 1, 1)
    const count = geo.getAttribute('position').count
    geo.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3).fill(1), 3))
    geo.setAttribute('crystalAttr', new T.BufferAttribute(new Float32Array(count * 4).fill(0.5), 4))
    const mat = createCavernCrystalMaterial()
    const mesh = new T.InstancedMesh(geo, mat, 1)
    mesh.setColorAt(0, new T.Color(0.4, 0.8, 1.0))
    try {
      const frag = compileFragmentWgsl(mesh)
      const diffuse = statementFor(frag, 'DiffuseColor')
      const emissive = statementFor(frag, 'EmissiveColor')
      expect(countOccurrences(diffuse, 'vInstanceColor'), 'cavern-crystals DiffuseColor').toBe(1)
      expect(countOccurrences(emissive, 'vInstanceColor'), 'cavern-crystals EmissiveColor').toBe(1)
    } finally {
      mat.dispose()
      geo.dispose()
    }
  })

  it('uses custom coneColour with zero instanceColor on headlight cone batches', () => {
    const haze = createConeHaze()
    const near = createConeBatch(haze, 'near')
    const far = createConeBatch(haze, 'far', near)
    try {
      for (const [label, mesh] of [['near', near], ['far', far]] as const) {
        expect(mesh.instanceColor, `${label} cone has no instanceColor`).toBeNull()
        expect(mesh.geometry.getAttribute('coneColour'), `${label} cone carries coneColour`).toBeTruthy()
        const { fragment } = buildStages(mesh, WGSLNodeBuilder)
        expect(countOccurrences(fragment, 'vInstanceColor'), `${label} cone WGSL has no vInstanceColor`).toBe(0)
      }
    } finally {
      near.geometry.dispose()
      ;(near.material as T.Material).dispose()
    }
  })

  it('applies vInstanceColor strictly once in shared instanced pulse glow/ring compiled WGSL', () => {
    const geo = new T.PlaneGeometry(1, 1)
    const mat = createPulseGlowMaterial('glow', 'pulse-glow-728')
    const mesh = new T.InstancedMesh(geo, mat, 1)
    mesh.setColorAt(0, new T.Color(1, 0.7, 0.2))
    try {
      expect(mesh.instanceColor).toBeTruthy()
      const frag = compileFragmentWgsl(mesh)
      const diffuse = statementFor(frag, 'DiffuseColor')
      expect(countOccurrences(diffuse, 'vInstanceColor'), 'PulseGlow DiffuseColor').toBe(1)
    } finally {
      mat.dispose()
      geo.dispose()
    }
  })

  // Bug: a Glacial plant's leaves tinted by the ground, or its bark the ground's colour squared, near black on dark rock.
  it('gives a Glacial plant its ground colour once, and a leaf far above the ground none of it', () => {
    const geo = buildGlacialVariants()[0].far
    const atlas = createGlacialFloraAtlas()
    const { material } = createGlacialFloraMaterial(atlas.texture)
    const mesh = new T.InstancedMesh(geo, material, 1)
    mesh.setColorAt(0, new T.Color(1, 1, 1))
    try {
      const { vertex, fragment } = buildStages(mesh, WGSLNodeBuilder)
      const diffuse = statementFor(fragment, 'DiffuseColor')
      expect(countOccurrences(diffuse, '* vec4<f32>( vInstanceColor, 1.0 )'), 'multiplied by the ground').toBe(1)
      expect(countOccurrences(diffuse, '/ vInstanceColor'), 'divided by the ground').toBe(1)
      expect(countOccurrences(diffuse, 'vInstanceColor'), 'read at all').toBe(2)

      // The compiled lines up to the diffuse colour, worked out in plain numbers for one channel of a grey plant.
      const varying = (attribute: string) => vertex.match(new RegExp(`varyings\\.(\\w+) = ${attribute};`))![1]
      const js = fragment.slice(fragment.indexOf('// code', fragment.indexOf('@fragment')), fragment.indexOf(diffuse) + diffuse.length)
        .replace(/textureSample\([^)]*\)/g, 'texel').replace(/vec[234]<f32>\(/g, 'first(').replace(/\.xyz\b/g, '.x')
        .replace(/^\s*let /gm, 'var ').replace(/^\s*(\w+) = /gm, 'var $1 = ')
      const run = new Function('first', 'dot', 'mix', 'clamp', 'smoothstep', 'step', 'sqrt', 'max', 'texel', 'object', 'vInstanceColor',
        varying('pigment'), varying('tissue'), varying('position'), `${js}\nreturn DiffuseColor`)
      const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x))
      const smoothstep = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }
      /** `leaf` is 1 on a leaf and -1 on bark, `kind` below 1 on a Bristlecone, `up` metres above the root, and every uniform is `set`: 0 is day, 1 night with the ground's colour in full. */
      const drawn = (leaf: number, up: number, ground: number, set: number, kind = 0): number => {
        const uniform = Object.assign(Object(set), { x: set, y: set, z: set, w: set })
        return run((x: number) => x, (x: number) => x, (a: number, b: number, t: number) => a + (b - a) * t, clamp, smoothstep, (edge: number, x: number) => (x < edge ? 0 : 1), Math.sqrt, Math.max,
          { x: 0.5, y: 0.5, z: 0.5, w: 1 }, new Proxy({}, { get: () => uniform }), ground,
          { x: 0.12, y: 0.12, z: 0.12, w: kind }, { x: 0, y: 0, z: leaf, w: 0 }, { x: 0, y: up, z: 0 })
      }
      for (const ground of [0.05, 0.3, 1]) for (const [kind, leaf] of [[0, 'a needle'], [1.2, 'a petal']] as const) {
        expect(drawn(1, 5, ground, 0, kind), `${leaf} by day over ground ${ground}`).toBeCloseTo(0.12, 6)
        expect(drawn(1, 5, ground, 1, kind), `${leaf} at night over ground ${ground}`).toBeCloseTo(drawn(1, 5, 1, 1, kind), 6)
        expect(drawn(-1, 0, ground, 1) / drawn(-1, 0, 1, 1), `bark at the foot on ground ${ground}`).toBeCloseTo(ground, 6)
      }
    } finally {
      material.dispose()
      geo.dispose()
      atlas.texture.dispose()
    }
  })

  // Bug: a Desert plant's tint, or the ground colour of its bark, squared.
  it('tints a Desert plant once, and not at all in its light', () => {
    const geo = grow('Sunvault', 2, 802)
    const { mat } = desertSurface(new T.DataTexture(new Uint8Array(4), 1, 1), false)
    const mesh = new T.InstancedMesh(geo, mat, 1)
    mesh.setColorAt(0, new T.Color(1, 1, 1))
    try {
      const { fragment } = buildStages(mesh, WGSLNodeBuilder)
      const diffuse = statementFor(fragment, 'DiffuseColor')
      expect(countOccurrences(diffuse, 'vInstanceColor'), 'Desert DiffuseColor').toBe(1)
      expect(countOccurrences(fragment, 'vInstanceColor'), 'the whole fragment stage: its input and the diffuse').toBe(2)
    } finally {
      mat.dispose()
      geo.dispose()
    }
  })

  it('forbids TSL colorNode double-application of instanceColor across all of src/', () => {
    const srcRoot = new URL('../../src', import.meta.url).pathname
    const offenders: string[] = []
    for (const file of walkTs(srcRoot)) {
      const text = readFileSync(file, 'utf8')
      const rel = relative(srcRoot, file)
      if (/attribute\s*\(\s*['"]instanceColor['"]/.test(text)) {
        offenders.push(`${rel}: raw attribute('instanceColor') in TSL`)
      }
      if (/import\s*\{[^}]*\binstanceColor\b[^}]*\}\s*from\s*['"]three\/tsl['"]/.test(text)) {
        if (!READS_INSTANCE_COLOR.includes(rel)) {
          offenders.push(`${rel}: imports TSL instanceColor (verify it is never multiplied into colorNode)`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
