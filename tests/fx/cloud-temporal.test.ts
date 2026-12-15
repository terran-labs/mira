import { expect, it } from 'vitest'
import { float } from 'three/tsl'
import { Matrix4, Vector2, Vector3 } from 'three/webgpu'
import { CloudCheckerboard } from '../../src/fx/post/cloudCheckerboard'
import { cloudMarchFraction, cloudMarchStride } from '../../src/fx/post/cloudStrata'
import { CLOUD_INSIDE_REACH, CLOUD_NEAR_FROM, CLOUD_NEAR_KEEP, CLOUD_NEAR_TO, CLOUD_NO_HIT, clipCloudHistory, cloudHistoryWeight, cloudLatticeCells, cloudPreviousDisplacement, cloudReprojectDistanceCpu, compatibleCloudDepth, sameSkyHistory } from '../../src/fx/post/cloudTemporal'
import { visitHighLayers } from '../../src/fx/post/cloudHighLayers'
import { cloudDeckRayLimit, cloudLimbVisibility, cloudOrbitBlend } from '../../src/fx/post/cloudOrbit'

// Evaluate one scalar lane of the shader expressions with the same inputs as the GPU.
function scalar(n: any): number {
  if (n.isConstNode) return n.value
  if (n.isVarNode) return scalar(n.node)
  if (n.condNode) return scalar(n.condNode) ? scalar(n.ifNode) : scalar(n.elseNode)
  const a = scalar(n.aNode)
  if (n.method === 'sqrt') return Math.sqrt(a)
  if (n.method === 'abs') return Math.abs(a)
  const b = scalar(n.bNode)
  switch (n.method ?? n.op) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case '/': return a / b
    case '<': return Number(a < b)
    case '>': return Number(a > b)
    case 'max': return Math.max(a, b)
    case 'min': return Math.min(a, b)
    case 'mix': return a + (b - a) * scalar(n.cNode)
    case 'clamp': return Math.min(scalar(n.cNode), Math.max(a, b))
    case 'smoothstep': {
      const t = Math.max(0, Math.min(1, (scalar(n.cNode) - a) / (b - a)))
      return t * t * (3 - 2 * t)
    }
    default: throw Error('Unexpected shader expression ' + (n.method ?? n.op))
  }
}

it('covers the visible deck once within the step budget even for a clipped final interval', () => {
  for (const budget of [8, 12, 17, 32]) for (const length of [0.01, 30, 77, 101, 5000]) {
    const stride = scalar(cloudMarchStride(float(length), float(100), float(1 / budget)))
    for (const gather of [0, 0.3, 0.6]) {
      const at = (t: number) => scalar(cloudMarchFraction(float(t), float(gather)))
      let covered = 0
      for (let i = 0; i < budget && i * stride < 1; i++) {
        const a = at(i * stride), b = at(Math.min(1, (i + 1) * stride))
        expect(a).toBeCloseTo(covered)
        expect(b).toBeGreaterThan(a)
        covered = b
      }
      expect(covered).toBeCloseTo(1)
    }
  }
})

it('finds the same cloud noise coordinate through a turn without applying camera translation twice', () => {
  const old = new Vector2(0.0012, -0.0003)
  const clouds = { scale: 0.00017, worldSize: 2048, offset: new Vector2(0.0011, -0.00025) }
  const camera = new Matrix4().makeRotationY(1.4).multiply(new Matrix4().makeRotationX(0.5)).setPosition(100, 5, -440)
  const view = new Vector3()
  cloudPreviousDisplacement(view, clouds, old, camera.elements)
  const world = view.clone().applyMatrix4(camera).sub(new Vector3().setFromMatrixPosition(camera))
  const frequency = cloudLatticeCells(clouds) / clouds.worldSize
  expect(world.y).toBeCloseTo(0)
  expect(world.x * frequency + old.x * 1000).toBeCloseTo(clouds.offset.x * 1000)
  expect(world.z * frequency + old.y * 1000).toBeCloseTo(clouds.offset.y * 1000)
  cloudPreviousDisplacement(view, clouds, clouds.offset, camera.elements)
  expect(view.length()).toBe(0)
})

it('refreshes every cloud ray over four active draws including an odd last row and column', () => {
  const grid = new CloudCheckerboard()
  const renderTarget = { width: 1, height: 1 }
  const target = {
    renderTarget, autoUpdate: true, textureNeedsUpdate: false,
    setSize(width: number, height: number) { Object.assign(renderTarget, { width, height }) },
    updateBefore(_frame: unknown) {},
  }
  grid.attach(target, 0.5)
  for (const [width, height] of [[5, 7], [8, 4], [1, 1]]) {
    const frame = { renderer: { getDrawingBufferSize(v: { set(x: number, y: number): void }) { v.set(width * 2, height * 2) } } }
    const seen = new Set<number>()
    for (let draw = 0; draw < 4; draw++) {
      target.autoUpdate = false
      target.updateBefore(frame)
      target.autoUpdate = true
      target.updateBefore(frame)
      expect(grid.size.value.toArray()).toEqual([width, height])
      const phase = grid.phase.value
      for (let y = 0; y < renderTarget.height; y++) for (let x = 0; x < renderTarget.width; x++) {
        seen.add(Math.min(2 * y + phase.y, height - 1) * width + Math.min(2 * x + phase.x, width - 1))
      }
    }
    expect(seen.size).toBe(width * height)
  }
})

it('gives no weight to empty history and never lets a single old observation dominate a turn', () => {
  for (const limit of [0, 0.2, 0.8, 1]) {
    const weight = (prior: number) => scalar(cloudHistoryWeight(float(prior), float(limit)))
    expect(weight(0)).toBe(0)
    expect(weight(1)).toBeLessThanOrEqual(1 / 2)
    for (const n of [1, 2, 7, 254, 255]) {
      expect(weight(n)).toBeGreaterThanOrEqual(weight(n - 1))
      expect(weight(n)).toBeLessThanOrEqual(limit)
      expect(weight(n)).toBeLessThan(1)
      if (limit > 0) expect(weight(n)).toBeGreaterThan(0)
    }
  }
})

it('rejects history when a ridge uncovers the sky or a vehicle enters the view', () => {
  const accepts = (previous: number, expected: number) => scalar(compatibleCloudDepth(float(previous), float(expected)))
  expect(accepts(180, 6000)).toBe(0)
  expect(accepts(6000, 12)).toBe(0)
  expect(accepts(180, 181)).toBe(1)
})

it('keeps open-sky cloud history through a fast turn, and still drops sky that was just uncovered', () => {
  // Issue 709: the far plane at 20 km, a pixel 40 degrees off axis, the camera turned 2 degrees in a frame.
  // The planar test sees the same far point 3 % nearer along last frame's axis and throws the history
  // away: that frame showed the raw march, a flash on every thin cloud while the camera swung round.
  const far = 20000, off = 40 * Math.PI / 180, turn = 2 * Math.PI / 180
  const expected = far * (Math.cos(turn) - Math.tan(off) * Math.sin(turn))
  expect(scalar(compatibleCloudDepth(float(far), float(expected)))).toBe(0)
  // Sky now and sky then keeps it; terrain or a vehicle there last frame does not.
  expect(scalar(sameSkyHistory(float(far), float(far)))).toBe(1)
  expect(scalar(sameSkyHistory(float(180), float(far)))).toBe(0)
  expect(scalar(sameSkyHistory(float(6000), float(far)))).toBe(0)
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

it('maintains orbital deck coverage past the old range while respecting foreground depth', () => {
  const base = 320, top = 488
  for (const radius of [770, 57000]) for (const height of [9900, 10000, 10500, 11000, 13000]) {
    const limit = (depth: number) => scalar(cloudDeckRayLimit(float(depth), float(height), float(top), float(1 / radius)))
    const hit = cloudReprojectDistanceCpu(height, -1, base, top, 1 / radius)
    expect(hit).toBeCloseTo(height - top)
    expect(limit(height)).toBeGreaterThan(hit)
    expect(limit(hit - 20)).toBeCloseTo(hit - 20)
  }
  expect(scalar(cloudDeckRayLimit(float(13000), float(13000), float(top), float(0)))).toBe(CLOUD_NO_HIT)
  expect(scalar(cloudDeckRayLimit(float(13000), float(140), float(top), float(1 / 770)))).toBe(CLOUD_NO_HIT)
})

it('holds the surface deck and softens the orbital overhang around the planet limb', () => {
  const radius = 770, top = 488, altitude = 2800
  const visibility = (height: number, impactRatio: number) => scalar(cloudLimbVisibility(
    cloudOrbitBlend(float(height), float(top), float(1 / radius)),
    float(1 + height / radius), float(impactRatio / (1 + height / radius)),
  ))
  expect(visibility(140, 1.17)).toBe(1)
  expect(visibility(altitude, 0.9)).toBe(1)
  expect(visibility(altitude, 1.15)).toBe(0)
  expect(visibility(altitude, 1)).toBeGreaterThan(visibility(altitude, 1.04))
  expect(visibility(altitude, 1.04)).toBeGreaterThan(0)
  expect(visibility(top + radius / 2, 1.15)).toBeGreaterThan(0)
  expect(visibility(top + radius / 2, 1.15)).toBeLessThan(1)
})
