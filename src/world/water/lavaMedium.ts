/**
 * Shared sub-lava incandescent "glowing liquid furnace" medium (#477, #655).
 *
 * Submerged terrain/vehicles (`underwater.ts`), the lava surface's underside (`fx/material.ts`),
 * and the sky dome (`AlienSkyMesh.ts`) all evaluate the same far-colour function so every ray
 * under lava converges seamlessly to one molten furnace horizon with zero silhouette seams.
 */
import { Fn, float, mix, sin, smoothstep, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Pure CPU twin of `lavaMediumGlowFn` / `lavaMediumGlowF16`: the far-field molten furnace colour
 * along unit view direction `(viewX, viewY, viewZ)` from `(camX, camY, camZ)` at time `tNow`.
 */
export function lavaMediumFarColor(
  camX: number, camY: number, camZ: number,
  viewX: number, viewY: number, viewZ: number,
  tintR: number, tintG: number, tintB: number,
  tNow: number,
): [number, number, number] {
  const cpx = (camX + viewX * 3.5) * 0.75
  const cpy = (camY + viewY * 3.5) * 0.75 + tNow * 1.05
  const cpz = (camZ + viewZ * 3.5) * 0.75 + tNow * 0.32
  const c1 = Math.sin(cpx + Math.sin(cpy * 0.73 + cpz * 0.61))
    * Math.sin(cpz * 0.89 - Math.sin(cpx * 0.57 - cpy * 0.83))
  const cell = c1 * 0.5 + 0.5

  const kpx = (camX + viewX * 2.2) * 1.75 + tNow * 0.65
  const kpy = (camY + viewY * 2.2) * 1.75 + tNow * -1.2
  const kpz = (camZ + viewZ * 2.2) * 1.75
  const k1 = Math.sin(kpx + Math.sin(kpz * 0.91 - kpy * 0.67))
    * Math.sin(kpy * 0.79 + Math.sin(kpx * 0.63 + kpz * 0.71))
  const crust = smoothstepCpu(0.56, 0.76, k1 * 0.5 + 0.5)

  const upward = viewY * 0.5 + 0.5
  const tr = tintR * (0.45 + (1.18 - 0.45) * upward)
  const tg = tintG * (0.14 + (1.75 - 0.14) * upward)
  const tb = tintB * (0.10 + (2.2 - 0.10) * upward)
  const gain = (cell * 0.95 + 0.35) * (1 - crust * 0.72)
  return [tr * gain, tg * gain, tb * gain]
}

/**
 * Pure CPU twin of `lavaMediumFn` / `lavaMediumF16`: blends a surface's `lit` colour into the
 * molten furnace medium by transmittance `kept` (0 far, 1 at the camera). At `kept = 0`, matches
 * `lavaMediumFarColor` identically.
 */
export function lavaMediumShade(
  camX: number, camY: number, camZ: number,
  viewX: number, viewY: number, viewZ: number,
  tintR: number, tintG: number, tintB: number,
  litR: number, litG: number, litB: number,
  kept: number,
  tNow: number,
): [number, number, number] {
  const [gr, gg, gb] = lavaMediumFarColor(camX, camY, camZ, viewX, viewY, viewZ, tintR, tintG, tintB, tNow)
  const k = Math.max(0, Math.min(1, kept))
  const depthMix = 1 - k
  const fr = litR * (1 + (1.12 - 1) * depthMix) + tintR * (depthMix * 0.05)
  const fg = litG * (0.97 + (0.84 - 0.97) * depthMix) + tintG * (depthMix * 0.05)
  const fb = litB * (0.94 + (0.64 - 0.94) * depthMix) + tintB * (depthMix * 0.05)
  const sharpKept = Math.pow(k, 0.85)
  return [
    gr + (fr - gr) * sharpKept,
    gg + (fg - gg) * sharpKept,
    gb + (fb - gb) * sharpKept,
  ]
}

const lavaMediumGlowFn = Fn(([camPos, view, tint, tNow]: [N, N, N, N]) => {
  const cp = camPos.add(view.mul(3.5)).mul(0.75).add(vec3(0, tNow.mul(1.05), tNow.mul(0.32))).toVar()
  const c1 = sin(cp.x.add(sin(cp.y.mul(0.73).add(cp.z.mul(0.61))))).mul(sin(cp.z.mul(0.89).sub(sin(cp.x.mul(0.57).sub(cp.y.mul(0.83))))))
  const cell = c1.mul(0.5).add(0.5)
  const kp = camPos.add(view.mul(2.2)).mul(1.75).add(vec3(tNow.mul(0.65), tNow.mul(-1.2), 0)).toVar()
  const k1 = sin(kp.x.add(sin(kp.z.mul(0.91).sub(kp.y.mul(0.67))))).mul(sin(kp.y.mul(0.79).add(sin(kp.x.mul(0.63).add(kp.z.mul(0.71))))))
  const crust = smoothstep(0.56, 0.76, k1.mul(0.5).add(0.5))
  const upward = view.y.mul(0.5).add(0.5)
  // Deep crimson-red magma below, hot molten orange at eye level, golden-amber incandescent ceiling overhead.
  const thermalTint = mix(vec3(tint.x.mul(0.45), tint.y.mul(0.14), tint.z.mul(0.10)), vec3(tint.x.mul(1.18), tint.y.mul(1.75), tint.z.mul(2.2)), upward)
  return thermalTint.mul(cell.mul(0.95).add(0.35)).mul(float(1).sub(crust.mul(0.72)))
}, { camPos: 'vec3', view: 'vec3', tint: 'vec3', tNow: 'float', return: 'vec3' })

const lavaMediumGlowF16 = wgslFn(`
fn lavaMediumGlowF16(camPos : vec3<f32>, view : vec3<f32>, tint : vec3<f32>, tNow : f32) -> vec3<f32> {
  let cp = (camPos + view * 3.5) * 0.75 + vec3<f32>(0.0, tNow * 1.05, tNow * 0.32);
  let c1 = f16(sin(cp.x + sin(cp.y * 0.73 + cp.z * 0.61)) * sin(cp.z * 0.89 - sin(cp.x * 0.57 - cp.y * 0.83)));
  let cell = c1 * 0.5h + 0.5h;
  let kp = (camPos + view * 2.2) * 1.75 + vec3<f32>(tNow * 0.65, tNow * -1.2, 0.0);
  let k1 = f16(sin(kp.x + sin(kp.z * 0.91 - kp.y * 0.67)) * sin(kp.y * 0.79 + sin(kp.x * 0.63 + kp.z * 0.71)));
  let crust = smoothstep(0.56h, 0.76h, k1 * 0.5h + 0.5h);
  let upward = f16(view.y) * 0.5h + 0.5h;
  let tH = vec3<f16>(tint);
  let thermalTint = mix(tH * vec3<f16>(0.45h, 0.14h, 0.10h), tH * vec3<f16>(1.18h, 1.75h, 2.2h), upward);
  return vec3<f32>(thermalTint * (cell * 0.95h + 0.35h) * (1.0h - crust * 0.72h));
}
`)

/** Far-field sub-lava furnace colour for open sky/horizon pixels behind submerged geometry. */
export const callLavaMediumGlow = (camPos: N, view: N, tint: N, tNow: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return lavaMediumGlowF16({ camPos, view, tint, tNow })
  }
  return lavaMediumGlowFn(camPos, view, tint, tNow)
})()

const lavaMediumFn = Fn(([camPos, view, tint, lit, kept, tNow]: [N, N, N, N, N, N]) => {
  const glow = lavaMediumGlowFn(camPos, view, tint, tNow)
  // Keep close surfaces (cockpit interior, hull, near headlight pools) high-contrast without flat-orange washout,
  // blending smoothly into the incandescent molten furnace over distance.
  const depthMix = float(1).sub(kept)
  const furnaceLit = lit.mul(mix(vec3(1, 0.97, 0.94), vec3(1.12, 0.84, 0.64), depthMix)).add(tint.mul(depthMix.mul(0.05)))
  const sharpKept = kept.pow(0.85)
  return mix(glow, furnaceLit, sharpKept)
}, { camPos: 'vec3', view: 'vec3', tint: 'vec3', lit: 'vec3', kept: 'float', tNow: 'float', return: 'vec3' })

const lavaMediumF16 = wgslFn(`
fn lavaMediumF16(camPos : vec3<f32>, view : vec3<f32>, tint : vec3<f32>, lit : vec3<f32>, kept : f32, tNow : f32) -> vec3<f32> {
  let cp = (camPos + view * 3.5) * 0.75 + vec3<f32>(0.0, tNow * 1.05, tNow * 0.32);
  let c1 = f16(sin(cp.x + sin(cp.y * 0.73 + cp.z * 0.61)) * sin(cp.z * 0.89 - sin(cp.x * 0.57 - cp.y * 0.83)));
  let cell = c1 * 0.5h + 0.5h;
  let kp = (camPos + view * 2.2) * 1.75 + vec3<f32>(tNow * 0.65, tNow * -1.2, 0.0);
  let k1 = f16(sin(kp.x + sin(kp.z * 0.91 - kp.y * 0.67)) * sin(kp.y * 0.79 + sin(kp.x * 0.63 + kp.z * 0.71)));
  let crust = smoothstep(0.56h, 0.76h, k1 * 0.5h + 0.5h);
  let upward = f16(view.y) * 0.5h + 0.5h;
  let tH = vec3<f16>(tint);
  let thermalTint = mix(tH * vec3<f16>(0.45h, 0.14h, 0.10h), tH * vec3<f16>(1.18h, 1.75h, 2.2h), upward);
  let glowCol = thermalTint * (cell * 0.95h + 0.35h) * (1.0h - crust * 0.72h);
  let kH = f16(clamp(kept, 0.0, 1.0));
  let depthMix = 1.0h - kH;
  let furnaceLit = vec3<f16>(lit) * mix(vec3<f16>(1.0h, 0.97h, 0.94h), vec3<f16>(1.12h, 0.84h, 0.64h), depthMix) + tH * (depthMix * 0.05h);
  let sharpKept = pow(max(kH, 0.0h), 0.85h);
  return vec3<f32>(mix(glowCol, furnaceLit, sharpKept));
}
`)

/** Submerged surface shading into the molten furnace medium (#477, #655). */
export const callLavaMedium = (camPos: N, view: N, tint: N, lit: N, kept: N, tNow: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return lavaMediumF16({ camPos, view, tint, lit, kept, tNow })
  }
  return lavaMediumFn(camPos, view, tint, lit, kept, tNow)
})()
