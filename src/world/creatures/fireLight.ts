/** Light reflected by Fire's animals from a bank or a molten crack (#1095). */
import { Vector4, type Object3D, type SkinnedMesh, type WebGPURenderer } from 'three/webgpu'
import { attribute, normalView, normalWorld, positionViewDirection, renderGroup, uniform, vec3 } from 'three/tsl'
import { shaderF16Enabled } from '../../core/shaderF16'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { seaLevel } from '../seaLevel'
import { skyAccessLight } from '../terrain/caves/skyAccessNodes'
import { fireBaseGround } from '../terrain/fireFlora/layout'
import { bankAt, type BankSources, type LavaBankField } from '../terrain/lavaBanks'
import { smoothstep } from '../terrain/noise'
import { ROCK_NOISE } from '../terrain/rockCover'
import { HeightSampler } from '../terrain/sampler'
import { seamShift } from '../terrain/seamShift'
import { isLandlocked, worldSeaKind } from '../terrain/settings'
import { shaderNoise3 } from '../terrain/snowCover'
import { sampleGrid, volcanicSoilShareAt } from '../terrain/surface'
import { ROAD_WIDTH } from '../terrain/roadConstants'

const reach = 35
const fold = (n: number) => Math.abs(n - Math.floor(n) - .5)

function lavaSea({ data: { settings } }: HeightSampler) {
  return settings && !settings.dry && !isLandlocked(settings) && worldSeaKind.value === 0 ? seaLevel() : -Infinity
}

/** The two joints and heat in volcanicRifts, averaged over a patch of ground.
 * Find stretches of hot glass, without trying to resolve a centimetre-wide lip. */
function rift(x: number, y: number, z: number, f16: boolean) {
  const noise = (k: number) => shaderNoise3(x*k, y*k, z*k, f16)
  const big = noise(ROCK_NOISE.broad), mid = noise(ROCK_NOISE.mid), grit = noise(ROCK_NOISE.fine)
  const heat = smoothstep(-.15, .42, mid + big*.58 + grit*.19)
  const warp = mid*2.7 + big*4 + grit*.27
  const u = .82*x + .41*y + .57*z + warp, v = -.57*x + .73*y + .82*z - .56*warp
  const across = u + fold(v*.16)*2.8 + fold(v*.53)*.71, branch = v + fold(u*.23)*1.85
  const edge = Math.min(13*fold(across/13), 34*fold(branch/19))
  return heat * (1 - smoothstep(.035 + .16*heat, 1.1, edge))
}

/** XYZ points towards the hot ground. W is the light left at the animal. */
export function fireLightAt(land: HeightSampler, banks: BankSources, x: number, y: number, z: number,
  f16: boolean, out: Vector4, shiftX = 0, shiftZ = 0, sea = lavaSea(land)) {
  out.set(0,0,0,0)
  function consider(dx: number, dy: number, dz: number, heat: number) {
    const d2 = dx*dx + dy*dy + dz*dz
    if (d2 >= reach*reach || d2 < .01 || heat <= out.w) return
    const d = Math.sqrt(d2), weight = heat * (1 - smoothstep(10,reach,d)) / (1 + .0045*d2)
    if (weight <= out.w) return
    // Reject an intervening ridge. Leave room for the hot lip at either end.
    for (let i = 1; i < d; ++i) {
      const t = i/d
      if (land.heightAt(x+t*dx,z+t*dz) > y+t*dy+.18) return
    }
    // The light crosses the lip from below, even on rising ground.
    // Use the same minimum downward slope as bankGround.
    const down = Math.min(dy, -.35 * Math.hypot(dx,dz))
    const length = Math.hypot(dx,down,dz)
    if (!length) return
    out.set(dx/length,down/length,dz/length,weight)
  }
  const hit = { distance:0, dirX:0, dirZ:0, surface:0 }
  function bank() {
    if (hit.surface < sea) return
    const d = hit.distance + 2
    consider(d*hit.dirX,hit.surface-y,d*hit.dirZ,1)
  }
  if (bankAt(banks,x,z,reach,hit)) {
    bank()
    // Only look past a hidden edge. Another pool or the next bend of the
    // same river can still light this side of the ridge.
    if (!out.w) {
      const { worldSize } = banks
      for (const disc of banks.discs) {
        if (bankAt({ worldSize, discs: [disc], strips: [] },x,z,reach,hit)) bank()
      }
      for (const strip of banks.strips) {
        if (!bankAt({ worldSize, strips: [strip], discs: [] },x,z,reach,hit)) continue
        const points = [strip.points[0],strip.points[1]]
        const bend = { worldSize, strips: [{ half: strip.half, points }], discs: [] }
        for (let i = 1; i < strip.points.length; i++) {
          points[0] = strip.points[i-1]
          points[1] = strip.points[i]
          if (bankAt(bend,x,z,reach,hit)) bank()
        }
      }
    }
  }
  // Rivers and pools have surveyed edges. The sea meets the actual ground
  // as its level moves. Sample fixed patches of open lava between frames.
  const dy = sea-y
  if (Math.abs(dy) < reach) {
    const r2 = reach*reach - dy*dy
    for (let px = 4*Math.ceil((x-reach)/4); px < x+reach; px += 4) {
      for (let pz = 4*Math.ceil((z-reach)/4); pz < z+reach; pz += 4) {
        const dx = px-x, dz = pz-z
        if (dx*dx+dz*dz < r2 && land.heightAt(px,pz) < sea) consider(dx,dy,dz,1)
      }
    }
  }
  // A dry court can stand a hundred metres from open lava. Sample fixed
  // patches so the pattern does not travel with a walking singer.
  const cx = 2*Math.round(x/2), cz = 2*Math.round(z/2)
  for (let px = cx-12; px <= cx+12; px += 2) for (let pz = cz-12; pz <= cz+12; pz += 2) {
    const h = land.heightAt(px,pz)
    if (h < sea) continue
    const hot = rift(px+shiftX,h,pz+shiftZ,f16)
    if (hot <= out.w || sampleGrid(land.data,land.data.roadDist,px,pz) < ROAD_WIDTH/2) continue
    const glass = 1 - volcanicSoilShareAt(land,px,pz,h)
    consider(px-x,h-y,pz-z,hot*smoothstep(.48,.93,glass))
  }
  return out
}

const lights = new WeakMap<Object3D,Vector4>()
const dark = new Vector4(0,0,0,0)

/** All levels use the same bones even though the meshes are detached.
 * Survey between frames, at most twice a second. A change of bank takes
 * about a second (95%). A stationary animal only needs another survey
 * when the drawn banks or the pattern on the ground change. */
export function fireLightFor(root: Object3D, land: Pick<HeightSampler,'heightAt'>, height: number, renderer: WebGPURenderer,
  banks: Pick<LavaBankField,'current'> | undefined, tile: { x: number; z: number }) {
  const current = dark.clone(), target = dark.clone()
  root.traverse(o => lights.set(o,current))
  let left = 0, pending = false
  let lastBanks: BankSources | undefined, lastShiftX = 0, lastShiftZ = 0, lastSea = -Infinity
  let shiftX = 0, shiftZ = 0
  const point = root.position.clone(), last = point.clone().setScalar(Infinity)
  const survey = () => {
    pending = false
    if (!root.parent || !(land instanceof HeightSampler)) return
    const f16 = shaderF16Enabled.value && renderer?.hasFeature?.('shader-f16') === true
    lastBanks = banks?.current
    lastSea = lavaSea(land)
    lastShiftX = shiftX
    lastShiftZ = shiftZ
    last.copy(point)
    fireLightAt(land,lastBanks ?? fireBaseGround(land).banks,last.x,last.y+height,last.z,f16,target,shiftX,shiftZ,lastSea)
  }
  return (dt: number, at = root.position): Readonly<Vector4> => {
    if (!(land instanceof HeightSampler) || !skyAccessLight.night) return current
    current.lerp(target, 1 - Math.exp(-3*dt))
    left -= dt
    if (!pending && left > 0) return current
    // Take the drawn tile and the shading odometer together, even while
    // waiting for idle time. Only the crack pattern uses their sum.
    point.copy(at)
    shiftX = tile.x + seamShift.value.x
    shiftZ = tile.z + seamShift.value.y
    if (pending) return current
    if (banks?.current === lastBanks && lavaSea(land) === lastSea && shiftX === lastShiftX && shiftZ === lastShiftZ &&
      last.distanceToSquared(at) < .25**2) return current
    pending = true
    left = .5
    if (typeof requestIdleCallback === 'function') requestIdleCallback(survey, { timeout: 200 })
    else setTimeout(survey,0)
    return current
  }
}

const night = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.night)

/** A broad warm reflection below the animal. Only a thin pane transmits it from behind. */
export function fireLight() {
  const source = uniform(dark.clone()).onObjectUpdate(({object}) =>
    lights.get((object as SkinnedMesh)?.skeleton?.bones[0]) ?? dark)
  const facing = normalWorld.dot(source.xyz)
  const wrap = facing.mul(.78).add(.29).max(0)
  const edge = normalView.dot(positionViewDirection).abs().oneMinus().clamp()
  const tint = attribute('color','vec3').max(0).sqrt()
  const warm = vec3(1,.29,.09).mul(source.w).mul(night).mul(hotExposureNode())
  const coat = warm.mul(tint.add(edge.mul(edge).mul(.24))).mul(wrap)
  const transmitted = warm.mul(tint.add(.12)).mul(facing.abs().mul(.38).add(.24))
  return { coat, transmitted }
}
