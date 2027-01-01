import * as THREE from 'three/webgpu'
import { Fn, If, dot, mix, positionView, positionWorld, renderGroup, sin, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { whaleSongLight } from '../../../../shared/skyFloorParams'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { SONG_SIZE, songMapSteps } from './songModes'
import type { WhaleSong } from './whaleSong'

// One map for the lifetime of the sea shader. Other worlds can compile
// it with an empty texel before the first visit to the Tropic.
const empty = new THREE.DataTexture(new Uint8Array(4), 1, 1)
empty.needsUpdate = true
const atlas = texture(empty)
export function* prepareSongRings() {
  if (atlas.value !== empty) return
  const pixels = yield* songMapSteps()
  const map = new THREE.DataTexture(pixels, SONG_SIZE, SONG_SIZE)
  map.name = 'Standing waves of the whale song'
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = map.needsUpdate = true
  atlas.value = map
}

const centre = uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
const axis = uniform(new THREE.Vector4()).setGroup(renderGroup)
const light = uniform(new THREE.Vector4()).setGroup(renderGroup)
const wake = uniform(new THREE.Vector4()).setGroup(renderGroup)

export function quietSea() { centre.value.w = 0 }

export function illuminateSong(song: WhaleSong, eye: THREE.Vector3, sea: number, size: number, boats: readonly WorldPerson[]) {
  const { x, z, radius, elapsed, drift, heading, note } = song
  const cx = nearestImage(x, eye.x, size), cz = nearestImage(z, eye.z, size)
  const distance = Math.hypot(cx-eye.x, cz-eye.z, sea-eye.y)
  const gain = whaleSongLight.value * song.glow * (1 - THREE.MathUtils.smoothstep(distance, 190, 340))
  if (gain <= 0) { quietSea(); return 0 }
  centre.value.set(cx, cz, sea, gain)
  axis.value.set(Math.cos(heading), Math.sin(heading), (1 + .006 * song.bend) / radius, elapsed)
  light.value.set(Number(note === 0), Number(note === 1), Number(note === 2), drift)

  // Only the closest moving hull or swimmer in the patch. Deflect
  // water in the direction of passage without disturbing the clock.
  wake.value.set(0, 0, 0, 0)
  let best = radius + 4
  for (const v of boats) {
    const height = Math.abs(v.y - sea)
    if (height > 3) continue
    const vx = v.vx ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (speed < .05) continue
    const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size)
    const d = Math.hypot(dx, dz)
    if (d >= best) continue
    best = d
    const scale = (1 - height / 3) / (speed + 2)
    wake.value.set(dx, dz, vx * scale, vz * scale)
  }
  return gain
}

// The two sea tiers meet here after shading both faces. Explicit mip
// level keeps the only lookup inside the nonuniform footprint branch.
export const songLight = Fn(([colour, ocean]: [THREE.Node<'vec4'>, THREE.Node<'bool'>]) => {
  const result = colour.toVar('songLit')
  If(centre.w.greaterThan(0).and(ocean), () => {
    const p = positionWorld.xz.sub(centre.xy).toConst('srP')
    const r2 = dot(p, p).mul(axis.z).mul(axis.z).toConst('srR2')
    If(r2.lessThan(1.25), () => {
      const time = axis.w
      const swell = positionWorld.y.sub(centre.z)
      const d = p.sub(wake.xy).toConst('srD')
      const pulled = wake.zw.mul(smoothstep(0, 16, dot(d, d)).oneMinus())
      // Backtrace the surface current. Broad eddies stretch the figure
      // without amplifying the little ripples as the note dies.
      const ripple = sin(p.yx.mul(vec2(1.9, 1.37)).add(p.mul(.74)).sub(time.mul(.53)))
      const eddy = sin(p.yx.mul(vec2(.28, .39)).add(sin(p.mul(.31).sub(time.mul(.07)))))
        .mul(vec2(.69, -.55)).add(vec2(.46, .09))
      const water = p.add(swell.mul(vec2(.51, -.41))).add(ripple.mul(.073))
        .sub(pulled).sub(eddy.mul(light.w)).toConst('flowP')
      const q = water.mul(axis.z).toConst('srQ')
      const uv = vec2(dot(q, axis.xy), q.y.mul(axis.x).sub(q.x.mul(axis.y))).mul(.5).add(.5)
      const range = positionView.z.negate().mul(axis.z).toConst('srEye')
      const mip = range.mul(.18).max(1).log2()
      const texel = atlas.sample(uv).level(mip)
      const density = dot(texel.rgb, light.xyz)
      // One jittered mote per palm of water. Hash a *local* address
      // so the seed survives world wraps and the short phone floats.
      const grid = water.mul(8).add(water.yx.mul(vec2(3.1, -3.1))).toConst('srGrid')
      const cell = grid.floor().toConst('srCell')
      const seed = vec3(cell, cell.x).mul(vec3(.1031, .103, .0973)).fract().toConst('srSeed')
      const h = seed.add(dot(seed, seed.yzx.add(3.33))).toConst('srH')
      const dice = h.xxy.add(h.yzz).mul(h.zyx).fract().toConst('dice')
      const offset = grid.fract().sub(.5).sub(dice.xy.sub(.5).mul(.86)).toConst('mote')
      const radius = dice.z.mul(.24).add(.12).toConst('moteR')
      const spot = smoothstep(0, radius.mul(radius).mul(1.75), dot(offset, offset)).oneMinus()
      const glint = sin(time.mul(1.62).add(texel.a.mul(9)).add(dice.y.mul(5))).mul(.38).add(.68)
      const core = spot.mul(glint).mul(dice.x.mul(dice.x).mul(2.3).add(.31))
      const life = smoothstep(dice.z.mul(1.95).add(.28), 4, light.w).oneMinus()
      const bright = mix(core, texel.a.mul(.35), smoothstep(1.5, 5, range)).add(.036)
      const shine = bright.mul(life).mul(density).mul(centre.w).mul(smoothstep(.84, 1.25, r2).oneMinus())
      const tint = vec3(.054, dice.y.mul(.39).add(.42), dice.y.mul(-.45).add(.85))
      result.assign(vec4(result.rgb.add(tint.mul(shine)), result.a))
    })
  })
  return vec4(result)
})
