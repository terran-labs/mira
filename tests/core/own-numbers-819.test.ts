/**
 * The ground's shader with a number of its own in more places (#819, src/core/ownNumbers.ts).
 *
 * The bugs this catches: a number moved where a small step is another draw or no number at all (a hash, a root, a point left
 * between two branches), or so far that a pattern shifts where someone could see it; a text that differs from visit to visit, so a browser cannot use the shader it kept; and a kept text that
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
/** Every root, power, logarithm and inverse angle of the main function, with what goes into it, and the lines that make that. */
const exact = (text: string): string[] => {
  const main = text.slice(text.indexOf('@fragment')), out: string[] = [], names = new Set<string>()
  for (const call of main.matchAll(/\b(?:sqrt|inverseSqrt|pow|log2?|acos|asin)\(/g)) {
    let end = call.index + call[0].length
    for (let depth = 1; depth; end++) { if (main[end] === '(') depth++; else if (main[end] === ')') depth-- }
    out.push(main.slice(call.index, end))
    for (const [name] of out[out.length - 1].matchAll(/\bnode(?:Var|Const)\d+\b/g)) names.add(name)
  }
  return [...out, ...main.split('\n').filter((line) => names.has(/^\s*(?:let\s+|var\s+)?(node\w+)[^=(]*=(?!=)/.exec(line)?.[1] ?? ''))]
}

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

  it('touches no helper function, no root and nothing but numbers, and leaves few places of the main function sharing one', () => {
    const main = text.fragment.indexOf('@fragment')
    expect(own.slice(0, main)).toBe(text.fragment.slice(0, main))
    expect(own.replace(NUMBER, '#')).toBe(text.fragment.replace(NUMBER, '#'))
    expect(exact(own)).toEqual(exact(text.fragment))
    const different = (t: string): number => new Set(numbers(t).map(bits)).size
    // Not a count to tune: under half as many again means three writes its text another way and the rule no longer reaches it.
    expect(different(own), 'the rule reaches the text').toBeGreaterThan(different(text.fragment) * 1.5)
  })

  it('moves none by more than a centimetre of pattern at the edge of the world, and leaves every edge on its side of the other', () => {
    expect(MOST * 2000).toBeLessThanOrEqual(0.01)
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

  const lines = (text: string): string[][] => ownNumbers(text).split('\n').slice(2, -2).map((line) => numbers(line))

  it('leaves alone a root and all that goes into it, a hash, edges close together and what is meant exactly', () => {
    const text = shader(
      'a = pow( max( b, 0.35 ), 0.35 );', 'nodeVar1 = ( c - 0.35 );', 'a = sqrt( nodeVar1 );', 'a = acos( ( b * 0.35 ) );',
      'a = fract( ( sin( b ) * 437.35 ) );', 'a = fract( ( sin( c ) * 437.35 ) );', 'a = smoothstep( 0.35, 0.351, b );', 'a = smoothstep( 0.351, 0.35, b );',
      'a = ( b * 0.5 );', 'c = ( d * 0.5 );', 'a = ( b * 1.0 );', 'c = ( d * 1.0 );')
    expect(ownNumbers(text)).toBe(text)
  })

  it('moves what scales, weighs and colours, and lets one sum worked out twice stay one sum', () => {
    const [a, c, e, g] = lines(shader('a = ( b * 0.35 );', 'c = smoothstep( 0.12, 0.35, d );', 'e = noise( ( b * 0.35 ) );', 'g = mix( vec3<f32>( 0.12, 0.35, 0.77 ), h, 0.35 );'))
    expect(e).toEqual(a)
    expect(new Set([...a, ...c, ...g].map(bits)).size).toBe(7)
    expect(g[2], 'used once: nothing to gain').toBe('0.77')
  })

  it('keeps one threshold on one value one number, so no point falls between two branches', () => {
    const [under, over, taken, spread, other] = lines(shader(
      'if ( ( nodeVar7 <= 0.35 ) ) {', 'if ( ( nodeVar7 > 0.35 ) ) {', 'a = ( ( 0.35 - nodeVar7 ) * e );', 'a = ( nodeVar7 - vec3<f32>( 0.35 ) );', 'c = ( nodeVar8 - 0.35 );'))
    expect([over, taken, spread]).toEqual([under, under, under])
    expect(other).not.toEqual(under)
  })

  it('gives two lines of one shape the same numbers: a slope is one pattern read at two places', () => {
    const [here, there] = lines(shader('nodeVar5 = noise( ( nodeVar4 * 0.35 ) );', 'nodeVar9 = noise( ( nodeVar8 * 0.35 ) );'))
    expect(there).toEqual(here)
    expect(here).not.toEqual(['0.35'])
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
