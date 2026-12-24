import { expect, it } from 'vitest'
import { float } from 'three/tsl'
import {
  CloudJitterClock, CLOUD_INSIDE_REACH, cloudHistorySurvivesResize, CLOUD_NEAR_FROM, CLOUD_NEAR_KEEP, CLOUD_NEAR_TO, CLOUD_NO_HIT,
  clipCloudHistory, cloudJitterPhase, cloudJitterTemporalOffset, cloudReprojectDistanceCpu, compatibleCloudDepth, sameSkyHistory,
} from '../../src/fx/post/cloudTemporal'
import { postCloudFarSkyKeep, postCloudTemporalBlend } from '../../src/fx/post/params'
import { cloudMarchFraction, cloudMarchStride } from '../../src/fx/post/cloudStrata'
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

it('adapts cloud march stride to clipped rays and gathers samples strictly inside [0, 1] (#709)', () => {
  const stride = (len: number, thick: number, budget: number) => scalar(cloudMarchStride(float(len), float(thick), float(1 / budget)))
  const frac = (u: number, gather: number) => scalar(cloudMarchFraction(float(u), float(gather)))
  // Long rays use the exact preset budget stride (1 / budget).
  expect(stride(1200, 200, 24)).toBeCloseTo(1 / 24, 6)
  expect(stride(200, 200, 24)).toBeCloseTo(1 / 24, 6)
  // Clipped short rays increase stride proportionally so fewer iterations cover the visible stretch.
  expect(stride(50, 200, 24)).toBeCloseTo(4 / 24, 6)
  expect(stride(1, 200, 24)).toBe(1)
  // Gathering compresses early intervals toward entry and covers [0, 1] monotonically.
  for (const gather of [0, 0.25, 0.55]) {
    expect(frac(0, gather)).toBeCloseTo(0, 6)
    expect(frac(1, gather)).toBeCloseTo(1, 6)
    let prev = 0
    for (let i = 1; i <= 12; i++) {
      const next = frac(i / 12, gather)
      expect(next).toBeGreaterThan(prev)
      prev = next
    }
    if (gather > 0) expect(frac(0.5, gather)).toBeLessThan(0.5)
  }
})

// Bug this catches: a time offset that stays inside part of the step leaves each Bayer cell marching its own
// slice for good. History then settles each pixel on a different value: a fixed checker in far cloud (#824).
it('takes every pixel through the same march phases, whichever Bayer cell it is in (#824)', () => {
  expect([0, 1, 2, 3].map(cloudJitterTemporalOffset)).toEqual([0, 0.5, 0.25, 0.75])
  // Exact period 4: no slow beat for a travelling ripple to form on.
  for (let f = 0; f < 32; f++) expect(cloudJitterTemporalOffset(f)).toBe(cloudJitterTemporalOffset(f + 4))
  const phase = (x: number, y: number, f: number) => {
    const p = cloudJitterPhase(x, y) + cloudJitterTemporalOffset(f)
    return p - Math.floor(p)
  }
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    // Over four frames, one pixel: the whole step in even quarters, so its average matches its neighbours'.
    expect([0, 1, 2, 3].map(f => phase(x, y, f)).sort()).toEqual([0, 0.25, 0.5, 0.75])
  }
  for (let f = 0; f < 4; f++) {
    // In one frame, one 2x2 cell: still all four phases, so the tent mean cancels the stipple without history.
    expect([[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => phase(x, y, f)).sort()).toEqual([0, 0.25, 0.5, 0.75])
  }
})

it('steps the march once per drawn frame, whatever the frame cap skips (#824)', () => {
  // Animation frames per drawn frame: 1 uncapped, 2 for 60 on 120 Hz, 3 for 30 on 90 Hz, 4 for 30 on 120 Hz.
  for (const stride of [1, 2, 3, 4]) {
    const clock = new CloudJitterClock()
    const seen = [0, 1, 2, 3].map(i => {
      const offset = clock.offset(100 + i * stride)
      expect(clock.offset(100 + i * stride)).toBe(offset) // a second cloud pass in the same frame
      return offset
    })
    expect(seen).toEqual([0, 0.5, 0.25, 0.75])
  }
})

it('always fades a cloud trail on far open sky, whatever the two settings are tuned to (#824)', () => {
  // A trail that never faded would smear every cloud that ever crossed the sky. Each frame keeps
  // history weight x far-sky share of it, so both ceilings must stay below 1.
  expect(postCloudTemporalBlend.def.max!).toBeLessThan(1)
  expect(postCloudFarSkyKeep.def.max!).toBeLessThan(1)
  expect(postCloudFarSkyKeep.def.min).toBe(0)
  // Three seconds at 60 fps at the slowest fade the sliders allow leaves under 1 percent.
  expect(Math.pow(postCloudTemporalBlend.def.max! * postCloudFarSkyKeep.def.max!, 180)).toBeLessThan(0.01)
})

it('never reads a cloud history that does not exist, and keeps one across a render-scale step (#824)', () => {
  // The first sizing has no history: reading it would show whatever the new target holds.
  expect(cloudHistorySurvivesResize(1, 1, 640, 360, false, 1)).toBe(false)
  // A step of the render scale keeps it, so the sky does not blink each time the governor moves.
  expect(cloudHistorySurvivesResize(640, 360, 576, 324, true, 1)).toBe(true)
  // The setting at 0 is the behaviour before this change.
  expect(cloudHistorySurvivesResize(640, 360, 576, 324, true, 0)).toBe(false)
  expect(cloudHistorySurvivesResize(640, 360, 640, 360, true, 0)).toBe(true)
})
