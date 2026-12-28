// #917: no tree stands on a cliff face, and taking those trees off moves nothing else.
// The bugs it catches: a conifer growing out of a sheer granite wall in mid-air (Alpine seed 4242),
// because placement checked only the root's normal and a rock face has small flat patches a root
// can land on; and a cull that shifts the other trees' looks or lets rock outcrops move on a world
// a player has already saved.
import { describe, expect, it, vi } from 'vitest'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { forestOccupancy, onCliffFace, plannedTrees, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

// Census worlds: the 4242 face that showed the fault, plus Alpine worlds with big granite faces.
const WORLDS = ['alpine.4242~terrain.alpineRevision=2', 'alpine.42~terrain.alpineRevision=2', 'alpine.2024~terrain.alpineRevision=2']
const worldOf = (link: string): TerrainData => {
  expect(applyWorldLink(link)).toBeTruthy()
  return generateTerrain(Number(/\.(\d+)/.exec(link)![1]), currentTerrainSettings())
}

describe('trees on cliffs (#917)', () => {
  it('refuses a root on a face, and keeps one on a cliff top, at a cliff foot or on a slope', () => {
    // Two 30 m walls with a 6 m ledge between them: rock above at x < -3, a drop below at x >= 3.
    const face = (x: number) => (x < -3 ? 60 : x < 3 ? 30 : 0)
    expect(onCliffFace(face, 0, 30, 0)).toBe(true)
    // One 30 m wall along x = 0: high ground for x < 0, low for x > 0.
    const wall = (x: number) => (x < 0 ? 30 : 0)
    expect(onCliffFace(wall, -2, 30, 0), 'cliff top').toBe(false)
    expect(onCliffFace(wall, 2, 0, 0), 'cliff foot').toBe(false)
    expect(onCliffFace(wall, -20, 30, 0)).toBe(false)
    // An ordinary 30 degree slope is no cliff.
    expect(onCliffFace(x => -0.58 * x, 0, 0, 0)).toBe(false)
  })

  for (const link of WORLDS) {
    it(`${link}: no tree on a face, and every survivor keeps its slot`, () => {
      const data = worldOf(link)
      const s = new HeightSampler(data)
      const at = (x: number, z: number) => s.heightAt(x, z)
      expect(data.trees.length).toBeGreaterThan(0)
      const perched: string[] = []
      for (let k = 0; k < data.trees.length; k += TREE_STRIDE) {
        const x = data.trees[k], y = data.trees[k + 1], z = data.trees[k + 2]
        if (onCliffFace(at, x, y, z)) perched.push(`${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}`)
      }
      expect(perched, 'trees on cliff faces').toEqual([])
      // Each of these worlds had trees on faces, so the cull ran. The plan holds every planted tree,
      // the survivors are the plan's trees in the same order with nothing changed, and slots ascend.
      const plan = data.treePlan!, slots = data.treeOriginalSlots!
      expect(plan, 'treePlan').toBeDefined()
      expect(slots.length).toBe(data.trees.length / TREE_STRIDE)
      expect(plan.length).toBeGreaterThan(data.trees.length)
      let j = 0
      for (let i = 0; i < slots.length; i++) {
        if (i) expect(slots[i]).toBeGreaterThan(slots[i - 1])
        const same = (p: number) => { for (let k = 0; k < TREE_STRIDE; k++) if (plan[p * TREE_STRIDE + k] !== data.trees[i * TREE_STRIDE + k]) return false; return true }
        while (j < plan.length / TREE_STRIDE && !same(j)) j++
        expect(j, `survivor ${i} found unchanged in the plan`).toBeLessThan(plan.length / TREE_STRIDE)
        j++
      }
    }, 60_000)
  }

  it('planners see every planted tree, so rock outcrops do not move on saved worlds', () => {
    // A Sierra outcrop world: outcrops refuse spots by trees, capped and in order, so a missing
    // tree could let one move. They must come out the same as with the cliff trees still standing.
    applyPlanet('alpine', 4242, { nameSeed: 1, fresh: true })
    const data = generateTerrain(4242, { ...currentTerrainSettings(), alpineRevision: 1 })
    const sampler = new HeightSampler(data)
    expect(plannedTrees(data)).toBe(data.treePlan ?? data.trees)
    const standing = { ...data, trees: plannedTrees(data), treePlan: undefined } as TerrainData
    expect(plantAlpineOutcroppings(data, sampler)).toEqual(plantAlpineOutcroppings(standing, sampler))
    expect(forestOccupancy(data)).toBe(forestOccupancy(standing))
  }, 60_000)

  it('a world adopted from the terrain worker keeps the plan, so its outcrops match a main-thread build (#866)', async () => {
    // The first world now comes from the worker at boot (#866, bootTerrain.ts): the same request as
    // any other world's, without far chunks. The plan must cross with the trees, or the first world
    // a player opens would place its rocks by the culled forest and differ from every later build.
    applyPlanet('alpine', 4242, { nameSeed: 1, fresh: true })
    const settings = { ...currentTerrainSettings(), alpineRevision: 1 }
    // The production handler, with the structured clone and transfer list a real worker applies.
    const scope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      reply: undefined as { data?: TerrainData; error?: string } | undefined,
      postMessage(reply: { data?: TerrainData; progress?: string }, transfer?: Transferable[]) { if (reply.progress === undefined) scope.reply = structuredClone(reply, { transfer }) },
    }
    // No module reset: the worker must read the same parameter registry as the build beside it.
    vi.stubGlobal('self', scope)
    try { await import('../../src/world/terrain/terrainWorker') } finally { vi.unstubAllGlobals() }
    scope.onmessage!({ data: { key: 'boot:4242', seed: 4242, settings } })
    const adopted = scope.reply?.data
    if (!adopted) throw new Error(scope.reply?.error ?? 'The terrain worker produced no reply')
    // What the terrain does when it generates the world itself.
    const own = generateTerrain(4242, settings)
    sealSeam(own)
    applyRealHoleOpenings(own)
    expect(own.treePlan, 'this world had trees on faces').toBeDefined()
    expect(adopted.treePlan).toEqual(own.treePlan)
    expect(plantAlpineOutcroppings(adopted, new HeightSampler(adopted))).toEqual(plantAlpineOutcroppings(own, new HeightSampler(own)))
  }, 120_000)
})
