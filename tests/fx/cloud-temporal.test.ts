import { expect, it } from 'vitest'
import { float } from 'three/tsl'
import { CLOUD_INSIDE_REACH, CLOUD_NEAR_FROM, CLOUD_NEAR_KEEP, CLOUD_NEAR_TO, CLOUD_NO_HIT, clipCloudHistory, cloudReprojectDistanceCpu, compatibleCloudDepth } from '../../src/fx/post/cloudTemporal'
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

/**
 * Flying up through the deck (issue 433): the history is reprojected at the distance of the
 * cloud each pixel shows. It was a flat plane at the deck's middle height, which stood a metre
 * in front of the lens just under that height and ten kilometres off just over it: the picture
 * was dragged like a sheet as the camera crossed. What must stay true: nothing about that
 * distance changes at the deck's middle, and it is bounded at its faces and inside.
 */
it('has no singularity at the deck\'s middle height, on a flat world or a round one', () => {
  const base = 320, top = 488, middle = (base + top) / 2
  for (const invR of [0, 1 / 2000]) for (const dirY of [-0.6, -0.1, -0.001, 0, 0.001, 0.1, 0.6, 1]) {
    const under = cloudReprojectDistanceCpu(middle - 0.5, dirY, base, top, invR)
    const over = cloudReprojectDistanceCpu(middle + 0.5, dirY, base, top, invR)
    // A metre of climb through the middle moves the distance by a metre or two, not by kilometres.
    expect(Math.abs(over - under), `1 / R ${invR}, ray ${dirY}`).toBeLessThan(3)
    expect(under).toBeGreaterThan(0)
    expect(under).toBeLessThanOrEqual(CLOUD_INSIDE_REACH)
  }
})

it('from below it is the base, from above the top, inside a short reach, and clear sky is far', () => {
  const base = 320, top = 488
  // Straight up from the ground, and straight down from high above.
  expect(cloudReprojectDistanceCpu(20, 1, base, top, 0)).toBeCloseTo(300, 9)
  expect(cloudReprojectDistanceCpu(800, -1, base, top, 0)).toBeCloseTo(312, 9)
  expect(cloudReprojectDistanceCpu(20, 1, base, top, 1 / 2000)).toBeCloseTo(300, 6)
  // A level view from under the deck meets it further off on a round planet, never behind.
  const far = cloudReprojectDistanceCpu(100, 0.02, base, top, 1 / 2000)
  expect(far).toBeGreaterThan(220 / 0.02 * 0.02)
  expect(far).toBeLessThanOrEqual(CLOUD_NO_HIT)
  // Looking away from the deck there is no cloud to follow.
  expect(cloudReprojectDistanceCpu(20, -0.5, base, top, 0)).toBe(CLOUD_NO_HIT)
  expect(cloudReprojectDistanceCpu(800, 0.5, base, top, 0)).toBe(CLOUD_NO_HIT)
  // Inside, cloud is round the lens whichever way it looks.
  for (const dirY of [-1, -0.2, 0, 0.2, 1]) {
    const d = cloudReprojectDistanceCpu(400, dirY, base, top, 1 / 2000)
    expect(d).toBeGreaterThan(0)
    expect(d).toBeLessThanOrEqual(CLOUD_INSIDE_REACH)
  }
  // Every climb from the ground to above the deck gives a finite, positive distance.
  for (let y = 0; y <= 900; y += 7) for (const dirY of [-0.9, -0.3, 0, 0.3, 0.9]) for (const invR of [0, 1 / 2000]) {
    const d = cloudReprojectDistanceCpu(y, dirY, base, top, invR)
    expect(Number.isFinite(d) && d > 0 && d <= CLOUD_NO_HIT, `y ${y}, ray ${dirY}`).toBe(true)
  }
})

it('holds near cloud less from the last frame than far cloud', () => {
  expect(CLOUD_NEAR_KEEP).toBeGreaterThan(0.3)
  expect(CLOUD_NEAR_KEEP).toBeLessThan(0.9)
  expect(CLOUD_NEAR_FROM).toBeLessThan(CLOUD_NEAR_TO)
})
