import { expect, it } from 'vitest'
import { float } from 'three/tsl'
import { clipCloudHistory, compatibleCloudDepth } from '../../src/fx/post/cloudTemporal'
import { visitHighLayers } from '../../src/fx/post/cloudHighLayers'

// Evaluate one scalar lane of the shader expressions with the same inputs as the GPU.
function scalar(n: any): number {
  if (n.isConstNode) return n.value
  if (n.isVarNode) return scalar(n.node)
  const a = scalar(n.aNode)
  if (n.method === 'sqrt') return Math.sqrt(a)
  if (n.method === 'abs') return Math.abs(a)
  const b = scalar(n.bNode)
  switch (n.method ?? n.op) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case '<': return Number(a < b)
    case 'max': return Math.max(a, b)
    case 'clamp': return Math.min(scalar(n.cNode), Math.max(a, b))
    default: throw Error('Unexpected shader expression ' + (n.method ?? n.op))
  }
}

it('rejects history when a ridge uncovers the sky or a vehicle enters the view', () => {
  const accepts = (previous: number, expected: number) => scalar(compatibleCloudDepth(float(previous), float(expected)))
  expect(accepts(180, 6000)).toBe(0)
  expect(accepts(6000, 12)).toBe(0)
  expect(accepts(180, 181)).toBe(1)
})

it('cannot leave a bright trail in clear sky or a dark hole in a uniform cloud', () => {
  const clip = (history: number, mean: number, second: number) => scalar(clipCloudHistory(float(history), float(mean), float(second)))
  expect(clip(1, 0, 0)).toBe(0)
  expect(clip(0, 0.5, 0.249999)).toBe(0.5)
  expect(clip(0.55, 0.5, 0.26)).toBe(0.55)
})

it('visits visible shells in front-to-back order at each camera altitude', () => {
  const heights = { mid: 600, cirrus: 900 }
  function order(eye: number) {
    const layers: string[] = []
    visitHighLayers(true, name => { if (eye > heights[name]) layers.push(name) })
    layers.push('deck')
    visitHighLayers(false, name => { if (eye <= heights[name]) layers.push(name) })
    return layers
  }
  expect(order(10)).toEqual(['deck', 'mid', 'cirrus'])
  expect(order(700)).toEqual(['mid', 'deck', 'cirrus'])
  expect(order(1000)).toEqual(['cirrus', 'mid', 'deck'])
})
