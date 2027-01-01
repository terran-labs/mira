import { afterEach, describe, expect, it } from 'vitest'
import type { BufferGeometry } from 'three/webgpu'
import { float } from 'three/tsl'
import { params } from '../../shared/params'
import { terrainLook } from '../../src/world/terrain/settings'
import { prevailingWindStrength } from '../../src/world/weather/wind'
import { createPlantWind } from '../../src/world/terrain/plantWind'
import { grow as fire, species as fireSpecies } from '../../src/world/terrain/fireFlora/plants'
import { growPlant as obsidian } from '../../src/world/terrain/obsidianFlora/plants'
import { growPlant as badlands } from '../../src/world/terrain/badlandsFlora/plants'
import { grow as desert, species as desertSpecies } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { grow as glacial, species as iceSpecies } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { largeFern } from '../../src/world/terrain/redwoods/largeFern'

// Evaluate the scalar TSL nodes used by the vertex stage, including live uniform reads.
// A separate reimplementation of the wind formula would miss a broken shader expression.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function read(n: any): number {
  if (typeof n.value === 'number') return n.value
  if (n.components) return n.node.value[n.components]
  if (!n.aNode) throw Error('Unexpected wind node ' + n.type)
  const a = read(n.aNode), b = n.bNode ? read(n.bNode) : 0
  switch (n.op ?? n.method) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case 'sin': return Math.sin(a)
    case 'abs': return Math.abs(a)
    case 'min': return Math.min(a, b)
    case 'max': return Math.max(a, b)
    case 'clamp': return Math.min(read(n.cNode), Math.max(a, b))
    default: throw Error('Unexpected wind operation ' + (n.op ?? n.method))
  }
}

const seed = 255104, size = 2048
const plants: [string, number, () => BufferGeometry][] = [
  ['Fire obsidian fern', 0, () => obsidian('fern', 1)],
  ['Alpine grove fern', 2, () => largeFern(seed, 'mid')],
  ['Tropic tree fern', 3, () => tropic(0, 1)],
  ['Tropic Cathedral Fig', 3, () => tropic(1, 1)],
  ['Mire crown', 8, () => mire('crown', 1, seed)],
  ['Mire lotus', 8, () => mire('lotus', 1, seed)],
  ['Rift Badlands cottonwood', 9, () => badlands('cottonwood', 1)],
]
for (const kind of fireSpecies) plants.push([kind, 0, () => fire(kind, 1, seed)])
for (const kind of desertSpecies) plants.push([kind, 1, () => desert(kind, 1, seed)])
for (const kind of iceSpecies) plants.push([kind, 4, () => glacial(kind, 1, seed)])

const look = terrainLook.value
afterEach(() => { params.set(terrainLook.def.id, look) })

describe('wind on planted geometry', () => {
  it.each(plants)('%s moves above the root only during game time', (_, biome, grow) => {
    params.set(terrainLook.def.id, biome)
    const field = createPlantWind(), geo = grow()
    const pos = geo.getAttribute('position'), flesh = geo.getAttribute('flesh'), flora = geo.getAttribute('flora')
    let tip = 0
    for (let i = 1; i < pos.count; i++) if (pos.getY(i) > pos.getY(tip)) tip = i
    const give = flesh ? float(flesh.getX(tip)) : flora ? float(flora.getY(tip)) : undefined
    const soft = float(flesh?.getW(tip) ?? flora?.getX(tip) ?? geo.getAttribute('leafWarmth')?.getX(tip) ?? 1)
    const sample = (y: number, x = -168) => {
      const d = field.offset(float(x), float(442), float(y), soft, give)
      return [read(d.x), read(d.y), read(d.z)]
    }
    const height = pos.getY(tip)
    field.step(.25, size)
    const first = sample(height), at = field.clock.value
    expect(Math.hypot(...first)).toBeGreaterThan(0)
    expect(first.every(Number.isFinite)).toBe(true)
    expect(Math.hypot(...sample(0))).toBe(0)
    expect(Math.hypot(...sample(-.3))).toBe(0)
    field.step(0, size)
    expect(field.clock.value).toBe(at)
    expect(sample(height)).toEqual(first)
    field.step(.5, size)
    expect(field.clock.value).toBeGreaterThan(at)
    const next = sample(height)
    expect(next).not.toEqual(first)
    expect(next).not.toEqual(sample(height, -156))
    sample(height, -168 + size).forEach((v, i) => expect(v).toBeCloseTo(next[i], 6))
    geo.dispose()
  })

  it('stops even a running wind field on the Moon', () => {
    const field = createPlantWind()
    params.set(terrainLook.def.id, 0)
    field.step(.5, size)
    expect(field.amplitude.value).toBeGreaterThan(0)
    params.set(terrainLook.def.id, 7)
    field.step(.5, size)
    expect(prevailingWindStrength()).toBe(0)
    const d = field.offset(float(1), float(2), float(6), float(1))
    expect(Math.hypot(read(d.x), read(d.y), read(d.z))).toBe(0)
  })
})
