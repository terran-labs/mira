import { float, vec3 } from 'three/tsl'
import { expect, it } from 'vitest'
import { waterUnderTirAngle, waterUnderWindowSoftness } from '../../src/world/water/params'
import { undersideShade, WATER_IOR } from '../../src/world/water/underside'
import { sumOf } from '../lib/shaderSum'

const halfBuilder = {
  enableShaderF16() {}, enableDirective() {},
  renderer: { hasFeature: (name: string) => name === 'shader-f16' },
}

// Look straight up and tip the wave. The refracted ray stays high enough that
// seeThrough is the green transmission, with no extra horizon fade.
function transmission(cosI: number) {
  const critical = waterUnderTirAngle.def.default * Math.PI / 180
  const edge = Math.sin(critical) * waterUnderWindowSoftness.def.default * Math.PI / 180
  const shade = undersideShade({
    lookUp: vec3(0, 1, 0), normal: vec3(Math.sqrt(1 - cosI * cosI), cosI, 0),
    critCos: float(Math.cos(critical)), minEdge: float(edge), pixelCos: float(0),
    sunDir: vec3(0, 1, 0), sunCol: vec3(0), shallow: vec3(0), deep: vec3(0), dayLight: float(1),
  })
  const [, , , through] = sumOf(shade)
  // Stop at the actual transmission input. The colour mix itself is native WGSL.
  const half = shade.shaderNode.jsFunc([], halfBuilder)
  const [, green] = sumOf(half.getParameters().transmit)
  expect(green).toBeCloseTo(through, 6)
  return through
}

it('dissolves wave highlights into total reflection without a cliff on either shader tier (#1466)', () => {
  const critical = Math.sqrt(1 - 1 / (WATER_IOR * WATER_IOR))
  const step = 0.0001
  expect(transmission(critical - step)).toBe(0)
  // Halving the step towards the cutoff must also reduce the slope there.
  // Raw Fresnel does the opposite, even behind a centred smoothstep mask.
  expect(transmission(critical + step)).toBeLessThanOrEqual(transmission(critical + 2 * step) / 2)
  let last = 0
  for (let i = 0; i <= 100; i++) {
    const value = transmission(critical + i * 0.001)
    expect(value).toBeGreaterThanOrEqual(last)
    expect(value - last).toBeLessThan(0.05)
    last = value
  }
  expect(transmission(1)).toBeCloseTo(1 - ((WATER_IOR - 1) / (WATER_IOR + 1)) ** 2, 5)
})
