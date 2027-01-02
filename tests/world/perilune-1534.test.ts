import { beforeAll, expect, it } from 'vitest'
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { RayCaster, ShapeCaster } from '../../src/vehicles/rayCast'
import { castWheelVolume, createWheelVolumeHit } from '../../src/vehicles/chassis/WheelContact'
import { tyreProbe } from '../../src/vehicles/chassis/WheelSuspension'
import { initPhysics, loopSurfaces, RAPIER } from '../../src/core/physics'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry, removeSpaceBaseCollider } from '../../src/world/architecture/meshBuilder'
import { bowl, lunarCircuit, offset } from '../../src/world/architecture/lunarCircuit'
import { coursePoint, periluneDetail, periluneSite } from '../../src/world/architecture/perilune'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

beforeAll(initPhysics)

it('keeps the aerodrome exclusive to the Moon, including when old planet links are opened', () => {
  for (const planet of PLANETS) {
    if (planet.id === 'moon') continue
    expect(periluneSite({ data: { settings: settingsForRecipe(planet) } } as HeightSampler)).toBeUndefined()
  }
})

it('keeps the same road under the wheels through both banks, the inversion and the jump lips', () => {
  const sampler = new HeightSampler(generateTerrain(canonicalSeed('moon'), settingsForRecipe(planetById('moon')!)))
  const site = periluneSite(sampler)!
  expect(site).toBeDefined()
  // The link may be resolved while the terrain exists but before a single
  // station mesh has been created. Both arrival paths need the same deck.
  const terrain: ProceduralTerrain = Object.assign(Object.create(ProceduralTerrain.prototype), { sampler, data: sampler.data })
  const early = terrain.meetPlain('perilune-low')!
  expect(early.deckY).toBe(site.y)
  expect(terrain.meetStart('perilune-low')?.position).toEqual(early.position)
  expect(terrain.meetPlain('perilune-low', undefined, [early.position])).toBeUndefined()
  const driver = terrain.meetPlain('perilune-access', undefined, [], 0)!
  const guest = terrain.meetPlain('perilune-access', undefined, [], 1)!
  expect(guest.position.distanceTo(driver.position)).toBeGreaterThanOrEqual(8)
  expect(guest.deckY).toBeCloseTo(driver.deckY!)
  expect(terrain.meetStart('perilune-access', undefined, [driver.position], 0)?.position).toEqual(guest.position)
  const ground = (u: number, v: number) => {
    const {x,z} = coursePoint(site,u,v)
    return sampler.heightAt(x,z)-site.y
  }
  const detail = periluneDetail(ground)
  const world = new RAPIER.World({ x: 0, y: -Number(planetById('moon')!.values['world.gravity']), z: 0 })
  const rays = new RayCaster(8), shapes = new ShapeCaster()
  try {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    const built = buildSpaceBaseGeometry(site.plan!, 1, true, ground, detail)
    const deck = attachSpaceBaseCollider(world, built)
    world.step()
    const origin = { x: 0, y: 0, z: 0 }, dir = { x: 0, y: 0, z: 0 }
    const ray = new RAPIER.Ray(origin, dir)
    // Every loop seam shares actual Rapier vertex indices. A single ray
    // exactly on the edge can round outside both triangles in float32.
    const loop = built.collider.loop!
    const stride = (bowl.length-1) * 6
    for (let i = 0; i < loop.indices.length; i += 6) {
      if (i >= stride) {
        expect(loop.indices[i]).toBe(loop.indices[i-stride+5])
        expect(loop.indices[i+1]).toBe(loop.indices[i-stride+2])
      }
      if (i % stride) {
        expect(loop.indices[i]).toBe(loop.indices[i-5])
        expect(loop.indices[i+5]).toBe(loop.indices[i-4])
      }
    }
    const hitVolume = createWheelVolumeHit()
    const probe = tyreProbe(1, 0.49, 5)
    for (const { rows, id } of lunarCircuit(ground)) {
      for (let i = 1; i < rows.length-1; i++) {
        const row = rows[i]
        // Fire into the outer lane along its own normal, including the
        // part that rolls past vertical. A downward ray would miss it.
        if (row.rim && id === 'north' && i%8 === 0) {
          const before = row.rim[5], after = row.rim[6]
          const half = Math.hypot(...after.centre.map((c, j) => c - before.centre[j]))/2
          const [rx, ry, rz] = offset(after, half, .7)
          ray.origin.x = rx + (rows[i+1].centre[0]-row.centre[0])*.01
          ray.origin.y = ry
          ray.origin.z = rz + (rows[i+1].centre[2]-row.centre[2])*.01
          ray.dir.x = -after.up[0]; ray.dir.y = -after.up[1]; ray.dir.z = -after.up[2]
          const hit = world.castRayAndGetNormal(ray, 1, true)
          if (!hit || Math.abs(hit.timeOfImpact-.7) > .05) throw Error('Missing outer bank at ' + i)
        }
        const [x, y, z] = offset(row, 0, 0.7)
        ray.dir.x = -row.up[0]; ray.dir.y = -row.up[1]; ray.dir.z = -row.up[2]
        // Cast a full wheel right on the join and single rays to either side.
        const right = new Vector3(...row.right), up = new Vector3(...row.up)
        const back = right.clone().cross(up)
        const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, back))
        const supported = castWheelVolume({
          world, body, rays, shapes, bx: x, by: y, bz: z, qx:q.x, qy:q.y, qz:q.z, qw:q.w,
          downX:-up.x, downY:-up.y, downZ:-up.z, wsx:right.x, wsy:right.y, wsz:right.z,
          wfx:-back.x, wfy:-back.y, wfz:-back.z, yaw:0, radius:0.5, halfWidth:0.245,
          reach:0.8, probe, widthScale:1, minNormalY:0.1,
        }, hitVolume)
        if (!supported) throw Error('Tyre lost the road on ' + id + ' at ' + i)
        for (const side of [-1, 1]) {
          const next = rows[i+side].centre
          ray.origin.x = x + (next[0]-row.centre[0])*.01
          ray.origin.y = y + (next[1]-row.centre[1])*.01
          ray.origin.z = z + (next[2]-row.centre[2])*.01
          const hit = world.castRayAndGetNormal(ray, 1, true)
          if (!hit || Math.abs(hit.timeOfImpact-0.7) > 0.03) throw Error('Broken road on ' + id + ' at ' + i + ' side ' + side + ' distance ' + hit?.timeOfImpact)
          if (id === 'loop') {
            expect(loopSurfaces.has(hit.collider)).toBe(true)
            const n = hit.normal
            expect(n.x*row.up[0] + n.y*row.up[1] + n.z*row.up[2]).toBeGreaterThan(0.99)
          }
        }
      }
    }
    removeSpaceBaseCollider(world, deck)
    expect(world.colliders.len()).toBe(0)
  } finally {
    rays.dispose()
    shapes.dispose()
    world.free()
  }
})
