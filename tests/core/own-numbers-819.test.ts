/**
 * The ground's shader with a number of its own in more places (#819, src/core/ownNumbers.ts).
 *
 * The bugs this catches: a number moved where a small step is another pattern or no number at all (a noise scale, a hash,
 * a threshold); a text that differs from visit to visit, so a browser cannot use the shader it kept; and a kept text that
 * the entry then asks for under another name, so a phone builds its slowest shader twice.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { MOST, groundOwnNumbers, ownNumbers } from '../../src/core/ownNumbers'
import { canonicalizeWgsl, installShaderModuleCache } from '../../src/core/shaderModuleCache'
import { createTerrainMaterial, inlandWaterFor } from '../../src/world/terrain/material'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { generateTerrain } from '../../src/world/terrain/generate'
import { KIND_VOLCANIC, currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { alpineLandscapeEnabled, alpineValleyActive } from '../../src/world/terrain/alpineValley'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { applyPlanet } from '../../src/world/planets'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const NUMBER = /(?<![\w.])\d+\.\d+(?![\dheEf.])/g
const numbers = (text: string): string[] => text.match(NUMBER) ?? []
const bits = (n: string): number => new Uint32Array(new Float32Array([+n]).buffer)[0]
const N = String.raw`-?\d+\.\d+`
/** The two places a number may move, cut out: whatever is left has to be the same text. */
const withoutRoles = (text: string): string => text
  .replace(new RegExp(String.raw`smoothstep\( ${N}, ${N},`, 'g'), 'smoothstep( #').replace(new RegExp(String.raw`vec3<f32>\( ${N}, ${N}, ${N} \)`, 'g'), '#')

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

const ground = (id: string, prof: 1 | 2, level: QualityLevel): { vertex: string; fragment: string } => {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  for (const [key, v] of Object.entries(presetFor(level))) params.set(key, v)
  applyPlanet(id, canonicalSeed(id), { source: 'preset', resetWorld: true, fresh: id === 'alpine' })
  snapSeaLevel()
  const data = generateTerrain(canonicalSeed(id), currentTerrainSettings()), s = data.settings
  const look = createTerrainMaterial(new ClipmapField().nodes()), geo = new T.PlaneGeometry(4, 4, 2, 2), n = geo.getAttribute('position').count
  for (const name of ['volcanic', 'road']) geo.setAttribute(name, new T.BufferAttribute(new Float32Array(n), 1))
  try {
    look.setLook(s.look, worldSeaKind.value === 0, s.kind === KIND_VOLCANIC && !!data.lava.lake, terrainSnowHeight(data), alpineValleyActive(data), alpineLandscapeEnabled(data), s.alpineRelief)
    look.setInlandWater(inlandWaterFor(data, seaLevel(), worldSeaKind.value), data)
    expect(look.material.name, 'the name the cache knows the ground by').toBe('terrain')
    return buildStages(new T.Mesh(geo, look.material), T.WGSLNodeBuilder)
  } finally { look.dispose(); geo.dispose() }
}

describe.each([['alpine', 'phone', 1, 3], ['alpine', 'desktop', 2, 3], ['archipelago', 'phone', 1, 3]] as [string, string, 1 | 2, QualityLevel][])('the ground of %s on a %s', (id, _size, prof, level) => {
  let text: { vertex: string; fragment: string }, own: string
  beforeAll(() => { text = ground(id, prof, level); own = ownNumbers(text.fragment) })

  it('moves only the edges of a smoothstep and whole colours, and no helper function at all', () => {
    const main = text.fragment.indexOf('@fragment')
    expect(own.slice(0, main)).toBe(text.fragment.slice(0, main))
    expect(withoutRoles(own)).toBe(withoutRoles(text.fragment))
    expect(new Set(numbers(own).map(bits)).size, 'more numbers of their own').toBeGreaterThan(new Set(numbers(text.fragment).map(bits)).size + 100)
  })

  it('moves none by more than the limit, and leaves every edge on its side of the other', () => {
    const before = numbers(text.fragment), after = numbers(own)
    expect(after.length).toBe(before.length)
    const far = before.flatMap((n, i) => n === after[i] || Math.abs(Math.fround(+after[i]) / Math.fround(+n) - 1) <= MOST ? [] : [`${n} to ${after[i]}`])
    expect(far).toEqual([])
    const sides = (t: string): number[] => [...t.matchAll(new RegExp(String.raw`smoothstep\( (${N}), (${N}),`, 'g'))].map((m) => Math.sign(+m[2] - +m[1]))
    expect(sides(own)).toEqual(sides(text.fragment))
  })

  it('is a sound shader, and the same one on every visit', () => {
    expect(shaderScopeErrors(text.vertex, own, 'wgsl')).toEqual(shaderScopeErrors(text.vertex, text.fragment, 'wgsl'))
    expect(ownNumbers(text.fragment)).toBe(own)
  })

  it('is one shader however three ordered and numbered the helpers', () => {
    // The same ground reached by another route: its helpers come in the opposite order under other numbers.
    const main = text.fragment.indexOf('@fragment'), parts = text.fragment.slice(0, main).split(/(?=(?:^|\n)[ \t]*fn\s+\w+\s*\()/)
    const helper = (part: string): boolean => /^\s*fn\s+fn\d+\s*\(/.test(part), turned = parts.filter(helper).reverse()
    expect(turned.length).toBeGreaterThan(3)
    const other = (parts.map((part) => helper(part) ? turned.shift()! : part).join('') + text.fragment.slice(main)).replace(/\bfn(\d+)\b/g, (_, n: string) => `fn${9000 - Number(n)}`)
    expect(other).not.toBe(text.fragment)
    expect(canonicalizeWgsl(ownNumbers(other))).toBe(canonicalizeWgsl(own))
  })
})

describe('own numbers', () => {
  const shader = (...lines: string[]): string => `@fragment\nfn main() {\n${lines.map((l) => `\t${l}\n`).join('')}}\n`

  it('leaves alone what scales, adds, compares, weighs or caps, however often a number is used', () => {
    const text = shader(
      'a = noise( ( p * 0.35 ) );', 'a = noise( ( p * vec3<f32>( 0.35, 0.12, 0.35 ) ) );', 'a = ( vec3<f32>( 0.35, 0.12, 0.35 ) * p );',
      'a = dot( p, vec3<f32>( 0.35, 0.12, 0.35 ) );', 'a = fract( ( sin( ( p.x * 0.35 ) ) * 0.12 ) );', 'if ( ( a > 0.35 ) ) {', 'if ( ( a == 0.35 ) ) {',
      'a = clamp( b, 0.12, 0.35 );', 'a = min( b, 0.35 );', 'a = pow( b, 0.35 );', 'a = mix( b, c, 0.35 );', 'a = vec3<f32>( 0.35 );', 'a = mix( ( b * vec3<f32>( 0.35, 0.12, 0.35 ) ), c, d );',
      'a = smoothstep( 0.35, e, b );', 'a = smoothstep( 0.35, 0.351, b );')
    expect(ownNumbers(text)).toBe(text)
  })

  it('moves edges and colours that are shared, and lets one sum worked out twice stay one sum', () => {
    const text = shader('a = smoothstep( 0.12, 0.35, b );', 'c = smoothstep( 0.12, 0.35, d );', 'e = ( smoothstep( 0.12, 0.35, b ) * f );', 'g = mix( vec3<f32>( 0.12, 0.35, 0.77 ), h, i );')
    const [a, c, e, g] = ownNumbers(text).split('\n').slice(2).map((line) => numbers(line))
    expect(e).toEqual(a)
    expect(new Set([...a, ...c, ...g].map(bits)).size).toBe(7)
    expect(g[2], 'used once: nothing to gain').toBe('0.77')
  })

  it('gives the device the changed text of the ground alone, and three its own text back', () => {
    const sent: string[] = [], made = new WeakMap<object, { module?: { module: unknown; entryPoint: string } }>()
    const device = { createShaderModule: vi.fn((d: { code: string }) => { sent.push(d.code); return { n: sent.length } }) }
    const backend = {
      isWebGPUBackend: true, device,
      get(key: object) { let e = made.get(key); if (!e) made.set(key, e = {}); return e },
      createProgram(program: { code: string }) { this.get(program).module = { module: this.device.createShaderModule({ code: program.code }), entryPoint: 'main' } },
    }
    installShaderModuleCache({ backend } as never, groundOwnNumbers)
    const code = shader('a = smoothstep( 0.12, 0.35, b );', 'c = smoothstep( 0.12, 0.35, d );')
    const program = (stage: string, name: string) => ({ code, stage, name })
    const first = program('fragment', 'terrain'), again = program('fragment', 'terrain')
    backend.createProgram(first); backend.createProgram(again)
    expect(sent).toEqual([ownNumbers(code)])
    expect([first.code, again.code]).toEqual([code, code])
    expect(backend.get(again).module).toEqual(backend.get(first).module)
    backend.createProgram(program('fragment', 'water')); backend.createProgram(program('vertex', 'terrain'))
    expect(sent.slice(1)).toEqual([code])
  })
})
