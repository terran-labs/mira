/**
 * World-agnostic large-wildlife minimap mark registry, herd clustering,
 * Alpine deer live publishing/cleanup, and Minimap rendering invariants (#799).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { faunaRange } from '../../shared/faunaParams'
import type { Game } from '../../src/core/Game'
import { Minimap, RIM } from '../../src/ui/Minimap'
import { mapWhaleSharks, mapWildlife } from '../../src/ui/minimapLayers'
import { WILDLIFE_CLUSTER_RADIUS, WildlifeMarks } from '../../src/ui/wildlifeMarks'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { buildTree, type PropertyDef } from '../../src/ui/inspector/model'
import type { Terrain } from '../../src/world/Terrain'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { activeWhaleSharks, setActiveWhaleSharks } from '../../src/world/water/whaleSharks/active'
import {
  forEachWildlifeMark,
  registerWildlifeMarkSource,
  wildlifeMarkSourceCount,
  type WildlifeMark,
} from '../../src/world/wildlifeMarks'

interface DrawOp {
  op: 'fill' | 'stroke'
  fillStyle?: string
  strokeStyle?: string
  globalAlpha: number
  hasPath: boolean
}

function createMinimapHarness(size = 1000) {
  const prevDocument = globalThis.document
  const prevWindow = globalThis.window
  const elements: { className: string; ops: DrawOp[] }[] = []
  const makeCtx = (owner: { ops: DrawOp[] }) => {
    const ops = owner.ops
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineJoin: 'miter',
      lineCap: 'butt',
      setTransform() {},
      translate() {},
      scale() {},
      save() {},
      restore() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      arc() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      fill(path?: unknown) {
        ops.push({ op: 'fill', fillStyle: String(ctx.fillStyle), globalAlpha: ctx.globalAlpha, hasPath: path !== undefined })
      },
      stroke(path?: unknown) {
        ops.push({ op: 'stroke', strokeStyle: String(ctx.strokeStyle), globalAlpha: ctx.globalAlpha, hasPath: path !== undefined })
      },
      drawImage() {},
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {},
    }
    return ctx
  }
  const makeEl = (tag: string) => {
    const styleMap = new Map<string, string>()
    const record = { className: '', ops: [] as DrawOp[] }
    if (tag === 'canvas') elements.push(record)
    return {
      tagName: tag.toUpperCase(),
      hidden: false,
      get className() { return record.className },
      set className(v: string) { record.className = v },
      width: 160,
      height: 160,
      textContent: '',
      dataset: {} as Record<string, string>,
      style: {
        transform: '',
        translate: '',
        opacity: '',
        top: '',
        left: '',
        getPropertyValue: (k: string) => styleMap.get(k) ?? '',
        setProperty: (k: string, v: string) => styleMap.set(k, v),
        removeProperty: (k: string) => styleMap.delete(k),
      },
      setAttribute() {},
      append() {},
      remove() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 160 }),
      getContext: tag === 'canvas' ? () => makeCtx(record) : undefined,
    }
  }
  ;(globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => makeEl(tag) }
  ;(globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 }
  const parent = makeEl('div')
  const minimap = new Minimap({ size, heightAt: () => 0 } as unknown as Terrain, parent as unknown as HTMLElement)
  const marksOps = elements.find(e => e.className === 'shell-minimap-marks')!.ops
  const cleanup = () => {
    minimap.dispose()
    ;(globalThis as unknown as { document: unknown }).document = prevDocument
    ;(globalThis as unknown as { window: unknown }).window = prevWindow
  }
  return { minimap, marksOps, cleanup }
}

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
})

describe('world-agnostic wildlife mark registry and cluster deduplication (#799)', () => {
  it('registers, iterates, and idempotently unregisters sources with zero leaks', () => {
    const baseline = wildlifeMarkSourceCount()
    const scratch: WildlifeMark = { x: 12, z: -8, kind: 'deer', groupId: 1 }
    const unregisterA = registerWildlifeMarkSource(emit => { emit(scratch) })
    const unregisterB = registerWildlifeMarkSource(emit => { emit({ x: 80, z: 20, kind: 'bear' }) })
    expect(wildlifeMarkSourceCount()).toBe(baseline + 2)

    const seen: Array<{ x: number; z: number; kind: WildlifeMark['kind'] }> = []
    forEachWildlifeMark(m => seen.push({ x: m.x, z: m.z, kind: m.kind }))
    expect(seen).toContainEqual({ x: 12, z: -8, kind: 'deer' })
    expect(seen).toContainEqual({ x: 80, z: 20, kind: 'bear' })

    unregisterA()
    unregisterA() // Idempotent
    expect(wildlifeMarkSourceCount()).toBe(baseline + 1)
    unregisterB()
    expect(wildlifeMarkSourceCount()).toBe(baseline)
  })

  it('clusters nearby same-species herd members safely across the planet seam and separates dispersed or distinct species', () => {
    const size = 1024
    const marks = new WildlifeMarks()
    const feed: WildlifeMark[] = [
      // Close deer family straddling the east/west wrap seam
      { x: 510, z: 4, kind: 'deer', groupId: 1 },
      { x: -510, z: 6, kind: 'deer', groupId: 1 },
      { x: 511, z: 5, kind: 'deer', groupId: 1 },
      // Dispersed lone deer far from the family
      { x: 100, z: -120, kind: 'deer', groupId: 2 },
      // Different species near the dispersed deer: must stay separate
      { x: 104, z: -118, kind: 'bear', groupId: 3 },
      // Non-finite noise ignored
      { x: Number.NaN, z: 0, kind: 'elk' },
    ]
    marks.update(size, true, emit => { for (const m of feed) emit(m) })
    expect(marks.count).toBe(3)

    const seamHerd = marks.points.slice(0, marks.count).find(p => p.kind === 'deer' && p.members === 3)
    expect(seamHerd).toBeDefined()
    expect(Math.abs(seamHerd!.x)).toBeGreaterThan(509)
    expect(seamHerd!.z).toBeCloseTo(5, 5)

    const loneDeer = marks.points.slice(0, marks.count).find(p => p.kind === 'deer' && p.members === 1)
    expect(loneDeer?.x).toBeCloseTo(100, 5)
    expect(loneDeer?.z).toBeCloseTo(-120, 5)

    const bear = marks.points.slice(0, marks.count).find(p => p.kind === 'bear')
    expect(bear?.members).toBe(1)
    expect(bear?.x).toBeCloseTo(104, 5)

    // Disabled clears marks immediately.
    marks.update(size, false, emit => { for (const m of feed) emit(m) })
    expect(marks.count).toBe(0)
  })
})

describe('Alpine deer live minimap integration and cleanup (#799)', () => {
  it('publishes live deer marks even when far away or at zero draw distance, clusters the family, and cleans up on dispose', () => {
    const terrain = generateTerrain(373048, {
      ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
    })
    const sampler = new HeightSampler(terrain)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let now = 1_800_000_000
    setDayClock(() => now)

    const prevRange = faunaRange.value
    const beforeCount = wildlifeMarkSourceCount()
    const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
    try {
      expect(wildlifeMarkSourceCount()).toBe(beforeCount + 1)

      const raw: WildlifeMark[] = []
      forEachWildlifeMark(m => raw.push({ ...m }))
      expect(raw.length).toBe(3)
      for (const m of raw) {
        expect(m.kind).toBe('deer')
        expect(Number.isFinite(m.x)).toBe(true)
        expect(Number.isFinite(m.z)).toBe(true)
      }

      // Close-knit Alpine deer family collapses into one crisp herd icon on the minimap.
      const clustered = new WildlifeMarks()
      clustered.update(terrain.size, true)
      expect(clustered.count).toBe(1)
      expect(clustered.points[0]!.kind).toBe('deer')
      expect(clustered.points[0]!.members).toBe(3)

      // Move camera far away (> 150 m) and zero out mesh draw range: marks stay live on the map clock.
      camera.position.set(400, 10, 400)
      params.set(faunaRange.def.id, 0)
      now += 15
      animals.update(15)
      const farMarks = new WildlifeMarks()
      farMarks.update(terrain.size, true)
      expect(farMarks.count).toBe(1)
      expect(Number.isFinite(farMarks.points[0]!.x)).toBe(true)
      expect(Number.isFinite(farMarks.points[0]!.z)).toBe(true)
    } finally {
      params.set(faunaRange.def.id, prevRange)
      animals.dispose()
    }

    // World switch / dispose leaves zero stale wildlife sources or marks.
    expect(wildlifeMarkSourceCount()).toBe(beforeCount)
    const afterDispose = new WildlifeMarks()
    afterDispose.update(terrain.size, true)
    expect(afterDispose.count).toBe(0)
  })
})

describe('Minimap deer icon drawing, rim behavior, settings, and whale shark parity (#799)', () => {
  it('draws deer icons inside the rim without rim arrows, fades near the edge, respects hud.mapWildlife, and preserves whale sharks', () => {
    vi.stubGlobal('Path2D', class {})
    const { minimap, marksOps, cleanup } = createMinimapHarness(1000)
    const prevWildlife = mapWildlife.value
    const prevSharks = mapWhaleSharks.value
    const prevActiveSharks = activeWhaleSharks

    const deer: WildlifeMark = { x: 80, z: 0, kind: 'deer', groupId: 1 }
    const unregister = registerWildlifeMarkSource(emit => emit(deer))
    const sharkPos = { x: -80, z: 0, mood: 'pod' as const }
    const sharkSource = {
      clock: { t: 0 },
      currentPlan: () => ({ size: 1000, families: [{ members: [{ adult: false }] }] }),
      mapPositions: () => [sharkPos],
    } as unknown as NonNullable<typeof activeWhaleSharks>

    let now = 0
    const draw = () => {
      marksOps.length = 0
      minimap.update(now += 200)
      return marksOps.slice()
    }

    try {
      expect(mapWildlife.def.default).toBe(true)
      params.set(mapWildlife.def.id, true)
      params.set(mapWhaleSharks.def.id, true)
      setActiveWhaleSharks(sharkSource)

      const inside = draw()
      const deerHeadFill = inside.find(op => op.op === 'fill' && op.hasPath && op.fillStyle === '#ffd996')
      const deerAntlerStroke = inside.find(op => op.op === 'stroke' && op.hasPath && op.strokeStyle === '#ffefd2')
      const sharkFill = inside.find(op => op.op === 'fill' && op.hasPath && op.fillStyle === '#87fff3')
      expect(deerHeadFill).toBeDefined()
      expect(deerHeadFill!.globalAlpha).toBeCloseTo(1, 5)
      expect(deerAntlerStroke).toBeDefined()
      expect(sharkFill).toBeDefined()

      // Approaching the rim fades smoothly below 1 without popping.
      const rimDist = RIM * 500
      deer.x = rimDist - 12
      const nearRim = draw().find(op => op.op === 'fill' && op.hasPath && op.fillStyle === '#ffd996')
      expect(nearRim).toBeDefined()
      expect(nearRim!.globalAlpha).toBeGreaterThan(0)
      expect(nearRim!.globalAlpha).toBeLessThan(1)

      // Past the rim: neither deer icon nor rim edge arrow is drawn.
      deer.x = rimDist + 1
      const pastRim = draw()
      expect(pastRim.some(op => op.fillStyle === '#ffd996')).toBe(false)
      expect(pastRim.some(op => op.strokeStyle === '#ffefd2')).toBe(false)

      // Toggle hud.mapWildlife off: hides deer while leaving Tropic whale sharks untouched.
      deer.x = 80
      params.set(mapWildlife.def.id, false)
      const hiddenWildlife = draw()
      expect(hiddenWildlife.some(op => op.fillStyle === '#ffd996')).toBe(false)
      expect(hiddenWildlife.some(op => op.fillStyle === '#87fff3')).toBe(true)

      // Toggle hud.mapWhaleSharks off: hides sharks while leaving deer visible.
      params.set(mapWildlife.def.id, true)
      params.set(mapWhaleSharks.def.id, false)
      const hiddenSharks = draw()
      expect(hiddenSharks.some(op => op.fillStyle === '#ffd996')).toBe(true)
      expect(hiddenSharks.some(op => op.fillStyle === '#87fff3')).toBe(false)
    } finally {
      unregister()
      setActiveWhaleSharks(prevActiveSharks)
      params.set(mapWildlife.def.id, prevWildlife)
      params.set(mapWhaleSharks.def.id, prevSharks)
      cleanup()
      vi.unstubAllGlobals()
    }
  })

  it('registers hud.mapWildlife under Settings -> Minimap with description and search aliases', () => {
    const defs = params.all().map(p => p.def as PropertyDef)
    const settings = buildTree(defs).find(s => s.id === 'performance')!
    const part = settings.parts.find(p => p.title === 'Minimap')!
    const ids = part.groups.flatMap(g => g.properties.map(p => p.id))
    expect(ids).toContain(mapWildlife.def.id)
    expect(ids).toContain(mapWhaleSharks.def.id)
    expect(part.aliases).toContain('deer')
    expect(part.aliases).toContain('wildlife')
    expect(DESCRIPTIONS[mapWildlife.def.id]?.length).toBeGreaterThan(10)
    expect(WILDLIFE_CLUSTER_RADIUS).toBeGreaterThan(0)
  })
})
