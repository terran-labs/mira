import { Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, type Object3D, type WebGPURenderer } from 'three/webgpu'
import { expect, it } from 'vitest'
import { coverPose, warmCoveredFleet } from '../../src/core/coveredFleet'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import type { CoveredWarm, Game, System } from '../../src/core/Game'
import { drawPlayerVehicleWarm } from '../../src/vehicles/PlayerVehicleWarm'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { warmZorbShields } from '../../src/vehicles/zorb'
import { warmGear } from '../../src/weapons/warm'

it('submits independent actors, gear and shields together and retries only unconfirmed poses', async () => {
  const scene = new Scene(), camera = new PerspectiveCamera(), systems: System[] = []
  const game = { scene, camera, add: (s: System) => systems.push(s), remove() {} } as unknown as Game
  const player = new Mesh(), bot = new Mesh(), gear = new Mesh(undefined, new MeshBasicMaterial()), held = new Set<string>()
  const release = warmGear(game, [[gear.geometry, gear.material]])
  const shields = warmZorbShields(game)
  const info = { render: { drawCalls: 0 } }
  let jetVisible = false
  type RenderObject = { scene: Scene; object: Mesh; material: Mesh['material']; geometry: Mesh['geometry']; pipeline: object }
  const objects = new Map<Mesh, RenderObject>()
  const backend = { device: {}, createRenderPipeline() {}, draw(o: RenderObject, stats: typeof info) {
    if (o.object !== bot || jetVisible) stats.render.drawCalls++
  } }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const frames: Object3D[][] = []
  const prepare = async (warm: CoveredWarm) => {
    for (const [key, model] of [['player', player], ['bot', bot], ['bot gear', bot]] as const) {
      if (warm.prepared?.(key)) continue
      coverPose(warm, key, model, draw => {
        scene.add(model)
        try { draw(undefined, model, key) } finally { model.removeFromParent() }
      })
    }
    await systems[0].warmCovered!(warm)
    await shields.warmCovered!(warm)
  }
  const run = () => warmCoveredFleet(prepare, held, CoveredPipelines.forRenderer(renderer, scene),
    async () => {}, work => work, roots => {
      frames.push([...roots])
      for (const root of roots) {
        expect(root.parent).toBe(scene)
        expect(root.visible).toBe(true)
        root.traverseVisible(mesh => {
          if (!(mesh instanceof Mesh)) return
          if (!objects.has(mesh)) objects.set(mesh, { scene, object: mesh, material: mesh.material, geometry: mesh.geometry, pipeline: {} })
          backend.draw(objects.get(mesh)!, info)
        })
      }
    }, () => undefined)
  try {
    expect(await run()).toBe(false)
    expect(frames[0]).toContain(player)
    expect(frames[0]).toContain(bot)
    expect(frames[0].some(root => root instanceof Group)).toBe(true)
    const shieldMaterials = new Set([...objects.values()].filter(o => o.object.userData.zorbShield).map(o => o.material))
    expect(shieldMaterials.size).toBeGreaterThan(1)
    expect(frames[1]).toEqual([bot])
    expect(scene.children).toEqual([])
    expect(held.has('player')).toBe(true)
    expect(held.has('bot')).toBe(false)
    expect(held.has('bot gear')).toBe(false)
    expect([...held].filter(key => key.startsWith('zorb:'))).toHaveLength(frames[0].filter(root => root.userData.zorbShield).length)
    frames.length = 0
    jetVisible = true
    expect(await run()).toBe(true)
    expect(frames.every(frame => frame.length === 1 && frame[0] === bot)).toBe(true)
    frames.length = 0
    expect(await run()).toBe(true)
    expect(frames).toEqual([])
    // Quality changes must cover every shield variant even with ride cleanup pending.
    const quality = [...shields.precompileQualityMeshes!([() => {}])]
    const prepared = new Set(quality.map(mesh => mesh.material))
    for (const material of shieldMaterials) expect(prepared.has(material)).toBe(true)
  } finally { shields.dispose?.(); release() }
})

it('restores each parked player transform after a nested production draw throws', () => {
  const scene = new Scene(), game = { scene, camera: new PerspectiveCamera() } as Game
  const model = () => ({ object: new Group(), update() {} }) as unknown as Vehicle
  const live = model(), first = model(), second = model()
  first.object.position.set(10, 4, 2)
  second.object.position.set(20, 8, 5)
  expect(() => drawPlayerVehicleWarm(game, live, first, { draw: () =>
    drawPlayerVehicleWarm(game, live, second, { draw: () => { throw new Error('device lost') } }) })).toThrow('device lost')
  expect(first.object.position.toArray()).toEqual([10, 4, 2])
  expect(second.object.position.toArray()).toEqual([20, 8, 5])
  expect(scene.children).toEqual([])
})
