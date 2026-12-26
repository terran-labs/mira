/**
 * Tunnel headlights on walls and clean cave-mouth transition (#1254).
 *
 * Bugs these catch:
 *   - on tiers without real-time SpotLights, tunnel walls and rock ribs stay black while only the
 *     floor is lit, leaving a hard ragged cutoff where the floor sheet slices into the rock;
 *   - enabling the cave-rock analytical beam leaks extra texture samplers, breaks WGSL/GLSL
 *     compilation, or splits NaturalArches' shared cave-rock pipeline key;
 *   - a 4 m hill ground-pool triangle straddling a cave mouth hangs a glowing fringe of light up
 *     into the opening above where the outer ground ends, or tilts solid approach-road normals
 *     toward the rising hillside above the mouth;
 *   - a thin dark band separates the outer ground light from the tunnel floor light at the mouth;
 *   - the local player's floor sheet double-lights a real-hole tunnel floor alongside the cave-rock
 *     analytical beam, or bots lose their tunnel floor sheet.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { FLOOR_LIFT, centreline, floorAt, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings, surfaceField, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { LampCaves } from '../../src/world/terrain/caves/lampCave'
import {
  clearCaveHeadlight,
  evalCaveHeadlightCpu,
  setCaveHeadlight,
} from '../../src/world/terrain/caves/caveHeadlight'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { LAMP_POSES, lampAxis } from '../../src/vehicles/effects/lamps'
import { CAVE_MOUTH_SHIFT, CAVE_MOUTH_SOFT, GroundPools, ICE_CLEAR, ICE_SOFT, POOL_CORE, POOL_PEAK, POOL_REFERENCE } from '../../src/vehicles/effects/pools'
import { headlightDarkGround, lampGroundGain } from '../../src/vehicles/effects/lampDarkGround'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const pose = LAMP_POSES.buggy
const worldPt = { x: 0, z: 0 }
let data: TerrainData
let tunnel: CavernPlacement
let lamps: LampCaves
const hill = (x: number, z: number) => terrainSurfaceAt(data, x, z)

beforeAll(() => {
  applyPlanet('archipelago', 8526, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  data = generateTerrain(8526, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  tunnel = data.caverns!.find((c) => c.through && c.realHole)!
  lamps = new LampCaves({ data })
})

afterEach(() => {
  clearCaveHeadlight()
})

afterAll(() => {
  clearCaveHeadlight()
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function makeCaveMesh(material: T.Material): T.Mesh {
  const geom = new T.BoxGeometry(4, 4, 4)
  const count = geom.attributes.position.count
  geom.setAttribute('cavernData', new T.BufferAttribute(new Float32Array(count * 4), 4))
  geom.setAttribute('caveFill', new T.BufferAttribute(new Float32Array(count), 1))
  geom.setAttribute('caveMouth', new T.BufferAttribute(new Float32Array(count), 1))
  return new T.Mesh(geom, material)
}

function edgeWeight(edge: number): number {
  return Math.min(1, Math.max(0, (edge - ICE_CLEAR) / ICE_SOFT))
}

describe('analytical cave-rock headlight beam (#1254)', () => {
  it('lights tunnel floors, curved coves, walls, and upper arches continuously and skips outside/off/backfaces', () => {
    const axis = lampAxis(pose, new T.Vector3())
    // Buggy at origin facing -Z, lamp at (0, restHeight, 0).
    setCaveHeadlight(0, pose.restHeight, 0, axis.x, axis.y, axis.z, pose.spread, pose.reach, 0.07, pose.x)

    // Tunnel floor 11 m ahead: lit smoothly even with perturbed bump normal (no floor-wall seam).
    const floorLit = evalCaveHeadlightCpu({
      px: 0, py: 0, pz: -11,
      geomNx: 0, geomNy: 1, geomNz: 0,
      bumpNx: 0, bumpNy: 0.96, bumpNz: -0.28,
      albedoR: 0.08, albedoG: 0.08, albedoB: 0.08,
    })
    expect(floorLit[0]).toBeGreaterThan(0.002)

    // Lower curved rock cove rising off the floor (ny = 0.72): smoothly lit so no ragged cutoff appears.
    const coveLit = evalCaveHeadlightCpu({
      px: 4.5, py: 0.4, pz: -10,
      geomNx: -0.69, geomNy: 0.72, geomNz: 0,
      bumpNx: -0.69, bumpNy: 0.72, bumpNz: 0,
      albedoR: 0.08, albedoG: 0.08, albedoB: 0.08,
    })
    expect(coveLit[0]).toBeGreaterThan(0.001)

    // Side wall 10 m ahead on a 4.8 m half-width tunnel, 2 m above floor, facing inward.
    const sideWallLit = evalCaveHeadlightCpu({
      px: 4.8, py: 2.0, pz: -10,
      geomNx: -1, geomNy: 0, geomNz: 0,
      bumpNx: -1, bumpNy: 0, bumpNz: 0,
      albedoR: 0.08, albedoG: 0.08, albedoB: 0.08,
    })
    expect(sideWallLit[0]).toBeGreaterThan(0.001)

    // Upper curved arch 14 m ahead, 3.3 m above floor, facing inward and slightly down.
    const invSqrt2 = Math.SQRT1_2
    const archLit = evalCaveHeadlightCpu({
      px: 4.0, py: 3.3, pz: -14,
      geomNx: -invSqrt2, geomNy: -invSqrt2, geomNz: 0,
      bumpNx: -invSqrt2, bumpNy: -invSqrt2, bumpNz: 0,
      albedoR: 0.08, albedoG: 0.08, albedoB: 0.08,
    })
    expect(archLit[0]).toBeGreaterThan(0.002)

    // Backfacing wall facing away from the beam gets zero light.
    expect(evalCaveHeadlightCpu({
      px: 4.8, py: 2.0, pz: -10,
      geomNx: 1, geomNy: 0, geomNz: 0,
      bumpNx: 1, bumpNy: 0, bumpNz: 0,
      albedoR: 0.2, albedoG: 0.2, albedoB: 0.2,
    })).toEqual([0, 0, 0])

    // Behind the vehicle or beyond reach gets zero light.
    expect(evalCaveHeadlightCpu({
      px: 0, py: 1, pz: 10,
      geomNx: 0, geomNy: 0, geomNz: -1,
      bumpNx: 0, bumpNy: 0, bumpNz: -1,
      albedoR: 0.2, albedoG: 0.2, albedoB: 0.2,
    })).toEqual([0, 0, 0])
    expect(evalCaveHeadlightCpu({
      px: 0, py: 1, pz: -(pose.reach + 2),
      geomNx: 0, geomNy: 0, geomNz: 1,
      bumpNx: 0, bumpNy: 0, bumpNz: 1,
      albedoR: 0.2, albedoG: 0.2, albedoB: 0.2,
    })).toEqual([0, 0, 0])

    // Disabled / cleared returns exact zero.
    clearCaveHeadlight()
    expect(evalCaveHeadlightCpu({
      px: 4.8, py: 2.0, pz: -10,
      geomNx: -1, geomNy: 0, geomNz: 0,
      bumpNx: -1, bumpNy: 0, bumpNz: 0,
      albedoR: 0.2, albedoG: 0.2, albedoB: 0.2,
    })).toEqual([0, 0, 0])
  })

  it('compiles cave-rock and arch materials cleanly in WGSL and GLSL with zero extra samplers and shared cache key', () => {
    const terrain = createTerrainMaterial()
    const cave = createCaveRock(terrain)
    const arch = createCaveRock(terrain, { isArch: true })
    const caveMesh = makeCaveMesh(cave.material)
    const archMesh = makeCaveMesh(arch.material)

    try {
      // NaturalArches must keep sharing cave-rock's compiled pipeline key.
      expect(arch.material.customProgramCacheKey()).toBe(cave.material.customProgramCacheKey())

      for (const [Builder, lang] of [
        [T.WGSLNodeBuilder, 'wgsl'],
        [T.GLSLNodeBuilder, 'glsl'],
      ] as const) {
        const caveSt = buildStages(caveMesh, Builder, [])
        expect(shaderScopeErrors(caveSt.vertex, caveSt.fragment, lang), `cave-rock (${lang})`).toEqual([])
        const archSt = buildStages(archMesh, Builder, [])
        expect(shaderScopeErrors(archSt.vertex, archSt.fragment, lang), `arch (${lang})`).toEqual([])

        // Zero extra texture samplers: cave-rock and arch keep identical sampler count (<= 2: sky access + terrain ground).
        const caveTex = lang === 'wgsl'
          ? (caveSt.fragment.match(/texture_2d</g) ?? [])
          : (caveSt.fragment.match(/uniform\s+sampler2D\b/g) ?? [])
        const archTex = lang === 'wgsl'
          ? (archSt.fragment.match(/texture_2d</g) ?? [])
          : (archSt.fragment.match(/uniform\s+sampler2D\b/g) ?? [])
        expect(caveTex.length, `sampler count in ${lang}`).toBe(archTex.length)
        expect(caveTex.length, `sampler bound in ${lang}`).toBeLessThanOrEqual(2)
      }
    } finally {
      caveMesh.geometry.dispose()
      archMesh.geometry.dispose()
      cave.dispose()
      arch.dispose()
      terrain.dispose()
    }
  })
})

describe('tunnel mouth seam and hanging fringe elimination (#1254)', () => {
  it('cuts the outside hill sheet cleanly at the HoleSkin opening with zero hanging fringe and zero dark gap', () => {
    const along = tunnel.portal - 12
    toWorld(tunnel, along, centreline(tunnel, along), worldPt)
    const object = new T.Object3D()
    object.position.set(worldPt.x, hill(worldPt.x, worldPt.z) + pose.restHeight - pose.y, worldPt.z)
    object.rotation.y = Math.atan2(-tunnel.dirX, -tunnel.dirZ)
    object.updateMatrixWorld(true)

    // 1. Check outside hill sheet alone (local vehicle with skipCaveFloor: true):
    // zero hanging light fringe in opening, zero fake hillside slope spikes, and soft natural
    // roll-off over the approach lip (no razor-sharp horizontal slice or floating floor ribbon).
    const localPools = new GroundPools(2)
    try {
      const tint = { r: 0.08, g: 0.12, b: 0.04 }
      localPools.update(
        [{ object, pose, size: 1, strength: 1, skipCaveFloor: true }],
        object.position,
        hill,
        (_x, _z, out) => { out.r = tint.r; out.g = tint.g; out.b = tint.b },
        data.cell,
        -data.size / 2,
        hill,
        (x, y, z, dx, dz, reach) => lamps.find(x, y, z, dx, dz, reach),
      )
      expect(localPools.drawn).toBe(1)
      const g = localPools.mesh.geometry
      const pos = g.getAttribute('position')
      const edge = g.getAttribute('poolEdge')
      const slope = g.getAttribute('poolSlope')
      const str = g.getAttribute('poolStrength')
      const index = g.index!

      let hungInOpening = 0
      let solidApproachLit = 0
      let steepApproachSpike = 0
      const sub = 6
      const floorRef = floorAt(tunnel, tunnel.portal) + FLOOR_LIFT + 0.5
      const lampAttr = g.getAttribute('poolLamp')
      const axisAttr = g.getAttribute('poolAxis')
      for (let k = 0; k < g.drawRange.count; k += 3) {
        const a = index.getX(k), b = index.getX(k + 1), c = index.getX(k + 2)
        const lx = lampAttr.getX(a), ly = lampAttr.getY(a), lz = lampAttr.getZ(a), cosSpread = lampAttr.getW(a)
        const ax = axisAttr.getX(a), ay = axisAttr.getY(a), az = axisAttr.getZ(a), reach = axisAttr.getW(a)
        for (let i = 0; i < sub; i++) {
          for (let j = 0; i + j < sub; j++) {
            const u = (i + 1 / 3) / sub, v = (j + 1 / 3) / sub, w = 1 - u - v
            const px = pos.getX(a) * w + pos.getX(b) * u + pos.getX(c) * v
            const py = pos.getY(a) * w + pos.getY(b) * u + pos.getY(c) * v
            const pz = pos.getZ(a) * w + pos.getZ(b) * u + pos.getZ(c) * v
            const pe = edge.getX(a) * w + edge.getX(b) * u + edge.getX(c) * v
            const ps = str.getX(a) * w + str.getX(b) * u + str.getX(c) * v
            const alpha = edgeWeight(pe) * ps
            const sf = surfaceField(data, tunnel, px, pz)
            // Evaluate the shader's cone and reach guard so we check actual lit fragments inside the beam.
            const tx = px - lx, ty = py - ly, tz = pz - lz
            const dist = Math.hypot(tx, ty, tz)
            const inBeam = dist > 1e-4 && dist < reach && (tx * ax + ty * ay + tz * az) / dist > cosSpread
            // Inside the open mouth above the floor within the beam cone: zero hanging light fringe.
            if (inBeam && sf < -0.5 && py > floorRef && alpha > 0.02) hungInOpening++
            // On solid approach ground before the mouth (realHoles clamps approach surfaceField to >= 0.01),
            // light must remain full across the approach meadow.
            if (inBeam && sf > 0 && alpha > 0.95) solidApproachLit++
          }
        }
      }
      // Solid flat meadow vertices ahead of the vehicle should not inherit a vertical hillside slope.
      for (let i = 0; i < pos.count; i++) {
        if (edge.getX(i) < ICE_CLEAR) continue
        const px = pos.getX(i), pz = pos.getZ(i)
        const dApproach = Math.hypot(px - worldPt.x, pz - worldPt.z)
        if (dApproach > 2 && dApproach < 6 && hill(px, pz) < hill(worldPt.x, worldPt.z) + 0.3) {
          const slopeMag = Math.hypot(slope.getX(i), slope.getY(i))
          if (slopeMag > 0.65) steepApproachSpike++
        }
      }
      expect(hungInOpening, 'hanging fringe pixels inside mouth opening').toBe(0)
      expect(solidApproachLit, 'lit solid approach pixels').toBeGreaterThan(20)
      expect(steepApproachSpike, 'fake hillside slope spikes on approach').toBe(0)

      // 1b. Smooth roll-off approaching the tunnel mouth lip across lateral offsets t = -2, 0, +2:
      // a 10 cm guillotine drops > 80% in one 0.25 m step right at the lip; our slope-scaled soft
      // lip rolls off gradually without any hard slice or sharp bright jump.
      const q = object.quaternion
      const uy = new T.Vector3(0, 1, 0).applyQuaternion(q)
      const uz = new T.Vector3(0, 0, 1).applyQuaternion(q)
      const lampPos = object.position.clone().addScaledVector(uy, pose.y).addScaledVector(uz, pose.z)
      const la = lampAxis(pose, new T.Vector3())
      const axis = new T.Vector3().addScaledVector(uy, la.y).addScaledVector(uz, la.z)
      const lift = lampGroundGain(0.2126 * tint.r + 0.7152 * tint.g + 0.0722 * tint.b, headlightDarkGround.value)
      const cosSpread = Math.cos(pose.spread)

      const evalPoolAt = (wx: number, wz: number) => {
        for (let k = 0; k < g.drawRange.count; k += 3) {
          const a = index.getX(k), b = index.getX(k + 1), d = index.getX(k + 2)
          const ax = pos.getX(a), az = pos.getZ(a)
          const bx = pos.getX(b), bz = pos.getZ(b)
          const dx = pos.getX(d), dz = pos.getZ(d)
          const det = (bz - dz) * (ax - dx) + (dx - bx) * (az - dz)
          if (Math.abs(det) < 1e-9) continue
          const u = ((bz - dz) * (wx - dx) + (dx - bx) * (wz - dz)) / det
          const v = ((dz - az) * (wx - dx) + (ax - dx) * (wz - dz)) / det
          const w = 1 - u - v
          if (u < -1e-5 || v < -1e-5 || w < -1e-5) continue
          const py = pos.getY(a) * u + pos.getY(b) * v + pos.getY(d) * w
          const pe = edge.getX(a) * u + edge.getX(b) * v + edge.getX(d) * w
          const ps = str.getX(a) * u + str.getX(b) * v + str.getX(d) * w
          const st = ps * edgeWeight(pe)
          if (st <= 0.001) return { lit: 0, alpha: 0 }
          const sx = slope.getX(a) * u + slope.getX(b) * v + slope.getX(d) * w
          const sz = slope.getY(a) * u + slope.getY(b) * v + slope.getY(d) * w
          const tx = lampPos.x - wx, ty = lampPos.y - py, tz = lampPos.z - wz
          const d2 = tx * tx + ty * ty + tz * tz
          const invD = 1 / Math.sqrt(d2)
          const lx = tx * invD, ly = ty * invD, lz = tz * invD
          const cosAng = -(lx * axis.x + ly * axis.y + lz * axis.z)
          if (cosAng <= cosSpread) return { lit: 0, alpha: st }
          const facingNum = ly - lx * sx - lz * sz
          if (facingNum <= 0) return { lit: 0, alpha: st }
          const facing = facingNum / Math.sqrt(sx * sx + 1 + sz * sz)
          const spotT = Math.min(1, Math.max(0, (cosAng - cosSpread) / (1 - cosSpread)))
          const spot = spotT * spotT * (3 - 2 * spotT)
          const dR2 = d2 / (pose.reach * pose.reach)
          const cut = dR2 < 1 ? (1 - dR2 * dR2) ** 2 : 0
          const shape = Math.min(1.5, Math.max(0, (spot * facing * cut * Math.min(invD, 2)) / POOL_REFERENCE))
          return { lit: (tint.r * lift * shape + shape * shape * POOL_CORE) * POOL_PEAK * st, alpha: st }
        }
        return { lit: 0, alpha: 0 }
      }

      const probePt = { x: 0, z: 0 }
      let maxAlphaStep = 0
      let midRampSamples = 0
      for (const lat of [-2, 0, 2]) {
        let prevAlpha = NaN
        for (let s = -2.5; s <= -0.5; s += 0.25) {
          toWorld(tunnel, s, centreline(tunnel, s) + lat, probePt)
          const sample = evalPoolAt(probePt.x, probePt.z)
          if (sample.alpha > 0.15 && sample.alpha < 0.85) midRampSamples++
          if (Number.isFinite(prevAlpha)) {
            const delta = Math.abs(sample.alpha - prevAlpha)
            if (delta > maxAlphaStep) maxAlphaStep = delta
          }
          prevAlpha = sample.alpha
        }
      }
      // Steep 42-degree approach bank must exhibit a multi-sample soft ramp (not a 0.10 m binary cliff).
      expect(midRampSamples, 'intermediate soft-rolloff samples across lip').toBeGreaterThanOrEqual(6)
      expect(maxAlphaStep, 'max 0.25 m alpha drop across mouth lip').toBeLessThan(0.42)
    } finally {
      localPools.dispose()
    }

    // 2. Check combined hill + floor edge continuity across the mouth threshold (no dark band for bots either)
    // and verify mouthSoft adapts to Archipelago 8526 cavern 0's steep approach bank.
    const cave = lamps.find(worldPt.x, hill(worldPt.x, worldPt.z) + pose.restHeight, worldPt.z, tunnel.dirX, tunnel.dirZ, pose.reach)!
    expect(cave).not.toBeNull()
    expect(cave.mouthSoft, 'slope-scaled mouthSoft on steep approach bank').toBeGreaterThan(0.6)
    let minCombined = Infinity
    for (let ds = -6; ds <= 6; ds += 0.1) {
      const s = tunnel.portal + ds
      toWorld(tunnel, s, centreline(tunnel, s), worldPt)
      const ge = cave.groundEdge(worldPt.x, worldPt.z)
      const fe = cave.floorEdge(worldPt.x, worldPt.z)
      const wGround = edgeWeight(ICE_CLEAR + (ge + CAVE_MOUTH_SHIFT) * (ICE_SOFT / CAVE_MOUTH_SOFT))
      const wFloor = edgeWeight(ICE_CLEAR + (fe + (CAVE_MOUTH_SOFT - CAVE_MOUTH_SHIFT)) * (ICE_SOFT / CAVE_MOUTH_SOFT))
      const sum = wGround + wFloor
      if (sum < minCombined) minCombined = sum
    }
    expect(minCombined, 'minimum combined mouth edge weight across threshold').toBeGreaterThanOrEqual(0.99)
  })

  it('skips the redundant floor sheet for the local player 23 m into a tunnel while keeping it for bots', () => {
    const along = 23
    toWorld(tunnel, along, centreline(tunnel, along), worldPt)
    const object = new T.Object3D()
    object.position.set(worldPt.x, floorAt(tunnel, along) + FLOOR_LIFT + pose.restHeight - pose.y, worldPt.z)
    object.rotation.y = Math.atan2(-tunnel.dirX, -tunnel.dirZ)
    object.updateMatrixWorld(true)

    const localPools = new GroundPools(2)
    const botPools = new GroundPools(2)
    try {
      localPools.update(
        [{ object, pose, size: 1, strength: 1, skipCaveFloor: true }],
        object.position,
        hill,
        (_x, _z, out) => { out.r = out.g = out.b = 0.4 },
        data.cell,
        -data.size / 2,
        hill,
        (x, y, z, dx, dz, reach) => lamps.find(x, y, z, dx, dz, reach),
      )
      botPools.update(
        [{ object, pose, size: 1, strength: 1 }],
        object.position,
        hill,
        (_x, _z, out) => { out.r = out.g = out.b = 0.4 },
        data.cell,
        -data.size / 2,
        hill,
        (x, y, z, dx, dz, reach) => lamps.find(x, y, z, dx, dz, reach),
      )
      expect(localPools.drawn, 'local vehicle facing inward 23 m into tunnel uses cave-rock analytical beam').toBe(0)
      expect(botPools.drawn, 'bot vehicle facing inward 23 m into tunnel keeps single floor pool sheet').toBe(1)
    } finally {
      localPools.dispose()
      botPools.dispose()
    }
  })
})
