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
 *     analytical beam, or bots lose their tunnel floor sheet;
 *   - the first metres of a mouth, floor, walls and roof, stay black in the player's own headlights, because they
 *     wear the outdoor ground, whose shader has no lamp (#1028);
 *   - the slabs, geodes and crystal clusters on a cave's walls stay black in the middle of that beam (#1513).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { FLOOR_LIFT, centreline, floorAt, toWorld, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings, surfaceField, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createWorld, initPhysics } from '../../src/core/physics'
import { LampCaves } from '../../src/world/terrain/caves/lampCave'
import {
  CAVE_HEADLIGHT_BEAM_B,
  CAVE_HEADLIGHT_BEAM_G,
  clearCaveHeadlight,
  evalCaveHeadlightCpu,
  setCaveHeadlight,
} from '../../src/world/terrain/caves/caveHeadlight'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createCaveFindMaterial } from '../../src/world/terrain/caves/caveFinds'
import { LAMP_POSES, lampAxis, lampHere, lampInCave } from '../../src/vehicles/effects/lamps'
import { CAVE_MOUTH_SHIFT, CAVE_MOUTH_SOFT, GroundPools, ICE_CLEAR, ICE_SOFT, POOL_CORE, POOL_PEAK, POOL_REFERENCE } from '../../src/vehicles/effects/pools'
import { headlightDarkGround, lampGroundGain } from '../../src/vehicles/effects/lampDarkGround'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const pose = LAMP_POSES.buggy
const worldPt = { x: 0, z: 0 }
let data: TerrainData
let tunnel: CavernPlacement
let lamps: LampCaves
const hill = (x: number, z: number) => terrainSurfaceAt(data, x, z)

beforeAll(async () => {
  await initPhysics()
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

  it('lights the slabs, geodes and crystal clusters on the walls in the same beam as the rock (#1513)', () => {
    const terrain = createTerrainMaterial(), rock = createCaveRock(terrain)
    const finds = createCaveFindMaterial(), box = new T.BoxGeometry(), count = box.getAttribute('position').count
    box.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3).fill(0.5), 3))
    box.setAttribute('findAttr', new T.BufferAttribute(new Float32Array(count * 4).fill(0.5), 4))
    const rockMesh = makeCaveMesh(rock.material), findMesh = new T.Mesh(box, finds)
    try {
      for (const [Builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        for (const [name, mesh] of [['cave-rock', rockMesh], ['cave-finds', findMesh]] as const) {
          const { vertex, fragment } = buildStages(mesh, Builder, [])
          expect(shaderScopeErrors(vertex, fragment, lang), `${name} (${lang})`).toEqual([])
          // The beam's own colour stands in the shader of whatever it lights.
          for (const part of [CAVE_HEADLIGHT_BEAM_G, CAVE_HEADLIGHT_BEAM_B]) expect(fragment.includes(String(part)), `${name} (${lang}) has no headlight`).toBe(true)
        }
      }
    } finally {
      rockMesh.geometry.dispose(); box.dispose()
      finds.dispose(); rock.dispose(); terrain.dispose()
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
  it("lights the first metres of a mouth, floor, walls and roof, in the player's own beam (#1028)", () => {
    const physics = createWorld(9.81), terrain = createTerrainMaterial(), rock = createCaveRock(terrain), pools = new GroundPools(8)
    const caverns = new Caverns(new T.Scene(), physics, new HeightSampler({ ...data, caverns: [tunnel] }), undefined, terrain, rock, false, false, () => terrain.material)
    let finer: T.BufferGeometry | null = null
    const caves = new LampCaves({ data, mouthRock: (c) => finer ?? caverns.mouthRock(c) })
    const shineFrom = (along: number, frames = 60, inCave = 0) => {
      toWorld(tunnel, along, centreline(tunnel, along), worldPt)
      const object = new T.Object3D(), ground = along < tunnel.portal ? hill(worldPt.x, worldPt.z) : floorAt(tunnel, along) + FLOOR_LIFT
      object.position.set(worldPt.x, ground + pose.restHeight - pose.y, worldPt.z)
      object.rotation.y = Math.atan2(-tunnel.dirX, -tunnel.dirZ)
      object.updateMatrixWorld(true)
      // A new mouth is taken in over a few frames.
      for (let frame = 0; frame < frames; frame++) pools.update([{ object, pose: lampInCave(pose, inCave, { ...pose }), size: 1, strength: 1, skipCaveFloor: true }], object.position, hill,
        (_x, _z, out, _beneath, inCave) => { out.r = 0.3; out.g = inCave ? 0.1 : 0.3; out.b = 0.1 }, data.cell, -data.size / 2, hill, (x, y, z, dx, dz, reach) => caves.find(x, y, z, dx, dz, reach))
    }
    try {
      // Where hill paint fades, the rock supplies the remaining fraction of the beam.
      const lip = caverns.mouthRock(tunnel)!
      expect(caverns.mouthRock(tunnel)).toBe(lip)
      const shares = lip.getAttribute('lampShare').array
      expect(shares.some(v => v > 0 && v < 1)).toBe(true)
      expect(shares.some(v => v === 0)).toBe(true)
      for (const back of [-12, -5]) {
        shineFrom(tunnel.portal + back)
        const g = pools.mesh.geometry, index = g.index!
        const pos = g.getAttribute('position'), tint = g.getAttribute('poolTint'), edge = g.getAttribute('poolEdge'), str = g.getAttribute('poolStrength'), up = g.getAttribute('poolUp')
        let walls = 0, roof = 0
        for (let k = 0; k < g.drawRange.count; k++) {
          const i = index.getX(k)
          if (edgeWeight(edge.getX(i)) * str.getX(i) < 0.9) continue
          if (Math.abs(up.getX(i)) < 0.3) walls++
          if (up.getX(i) < -0.5) roof++
          // Its floor is drawn with the ground outside and its walls with rock, so the light on each has that colour.
          if (up.getX(i) > 0.9) expect(tint.getY(i) / tint.getX(i), 'the floor has the colour of the ground outside').toBeCloseTo(1, 5)
          if (Math.abs(up.getX(i)) < 0.3) expect(tint.getY(i) / tint.getX(i), 'a wall has the colour of the rock').toBeCloseTo(1 / 3, 5)
        }
        expect(walls, `lit wall corners from ${back} m`).toBeGreaterThan(50)
        expect(roof, `lit roof corners from ${back} m`).toBeGreaterThan(50)
        // Down the middle of the road, off any shared corner. Within a metre or so of the lip the hill lies on the rock,
        // so both carry light and depth picks the one on top.
        for (let s = Math.max(tunnel.portal + back + 4, tunnel.portal - 8); s < tunnel.portal + 6; s += 0.23) {
          toWorld(tunnel, s, centreline(tunnel, s) + 0.013, worldPt)
          const bank = hill(worldPt.x, worldPt.z), floor = floorAt(tunnel, s) + FLOOR_LIFT
          const road = Math.min(bank, floor)
          let sum = 0, most = 0
          for (let k = 0; k < g.drawRange.count; k += 3) {
            const [a, b, c] = [index.getX(k), index.getX(k + 1), index.getX(k + 2)]
            const bx = pos.getX(b) - pos.getX(a), bz = pos.getZ(b) - pos.getZ(a), cx = pos.getX(c) - pos.getX(a), cz = pos.getZ(c) - pos.getZ(a)
            const px = worldPt.x - pos.getX(a), pz = worldPt.z - pos.getZ(a), det = bx * cz - cx * bz
            const v = (px * cz - cx * pz) / det, w = (bx * pz - px * bz) / det
            if (!(v >= 0 && w >= 0 && v + w <= 1)) continue
            const at = (q: { getX(i: number): number }) => q.getX(a) * (1 - v - w) + q.getX(b) * v + q.getX(c) * w
            if (at(up) < 0.3 || Math.abs(pos.getY(a) * (1 - v - w) + pos.getY(b) * v + pos.getY(c) * w - road) > 0.6) continue
            const light = edgeWeight(at(edge)) * at(str)
            sum += light
            most = Math.max(most, light)
          }
          expect(most, `light on the road ${(s - tunnel.portal).toFixed(1)} m past the portal, from ${back} m`).toBeGreaterThan(0.9)
          // Before the cut, only the bank should carry the beam. A second lit
          // face peeking through the bank makes its triangle edges visible.
          if (bank < floor || Math.abs(s - tunnel.portal + 2) > 1) expect(sum, `light laid twice ${(s - tunnel.portal).toFixed(1)} m past the portal`).toBeLessThan(1.1)
        }
      }
      // Driving in, the light on the rock stays with the car on every frame, as the hill's own sheet does.
      for (let along = tunnel.portal - 12; along < tunnel.portal - 4; along += 0.25) {
        shineFrom(along, 1)
        const g = pools.mesh.geometry, index = g.index!, lamp = g.getAttribute('poolLamp'), last = index.getX(g.drawRange.count - 1)
        let behind = 0
        for (let k = g.drawRange.start; k < g.drawRange.start + g.drawRange.count; k++) behind = Math.max(behind, Math.hypot(lamp.getX(index.getX(k)) - lamp.getX(last), lamp.getZ(index.getX(k)) - lamp.getZ(last)))
        expect(behind, `metres the light lags at ${along.toFixed(2)} m`).toBeLessThan(0.01)
      }
      // Past the line the lamps open wider: the light on the mouth opens with them on every frame, and covers all it reaches.
      for (let along = tunnel.portal - 4, inCave = 0; along < tunnel.portal + 2; along += 0.25, inCave += 0.04) {
        shineFrom(along, 1, inCave)
        const g = pools.mesh.geometry, index = g.index!, lamp = g.getAttribute('poolLamp'), cos = Math.cos(lampHere(lampInCave(pose, inCave, { ...pose }), -Infinity).spread)
        expect(g.drawRange.count, `the mouth is lit at ${along.toFixed(2)} m`).toBeGreaterThan(3)
        for (let k = g.drawRange.start; k < g.drawRange.start + g.drawRange.count; k++) expect(lamp.getW(index.getX(k)), `width of the light at ${along.toFixed(2)} m`).toBeCloseTo(cos, 6)
      }
      // A mouth with more corners than one patch has room for is lit whole: the same rock `k` times over is lit `k` times.
      const lit = (k: number) => {
        const from = caverns.mouthRock(tunnel)!, index = from.index!, geometry = new T.BufferGeometry()
        for (const name of ['position', 'insetFrame']) {
          const a = from.getAttribute(name), size = a.itemSize, out = new Float32Array(index.count * k * size)
          for (let i = 0; i < index.count * k; i++) for (let j = 0; j < size; j++) out[i * size + j] = a.array[index.getX(i % index.count) * size + j]
          geometry.setAttribute(name, new T.BufferAttribute(out, size))
        }
        geometry.setIndex(Array.from({ length: index.count * k }, (_, i) => i))
        finer = geometry
        shineFrom(tunnel.portal - 12)
        return pools.mesh.geometry.drawRange.count
      }
      const once = lit(1), more = lit(2) - once
      expect(more * 6, 'corners at the finest').toBeGreaterThan(57 ** 2)
      expect(lit(6) - once, 'all of a large mouth is lit').toBe(more * 5)
      finer = null
      shineFrom(tunnel.portal + 23)
      expect(pools.drawn, 'deep in, the rock lights itself').toBe(0)
    } finally {
      pools.dispose(); caverns.dispose(); rock.dispose(); terrain.dispose(); physics.free()
    }
  })
})
