/**
 * Minimap 3-tier landmark symbolism, local-range Tier 3 rim clamping,
 * host world layer controls, and authenticated full-visibility override (#557).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  LANDMARK_DEFAULT_COLORS,
  effectiveMapLayers,
  effectiveMapShow,
  landmarkTier,
  mapBases,
  mapLandmarks,
  mapMinorFeatures,
  mapPlayers,
  mapShow,
  shouldShowLandmark,
  type LandmarkKind,
} from '../../shared/mapParams'
import {
  Minimap,
  RIM,
  TIER3_RIM_RANGE,
  classifyLandmark,
  landmarkRimFade,
  type MapEntity,
} from '../../src/ui/Minimap'
import { mapLandmarks as personal, mapRim, mapSelf, mapSurface, mapVisible } from '../../src/ui/minimapLayers'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { buildTree, type PropertyDef } from '../../src/ui/inspector/model'
import { hasCreatorAccess, setCreatorSession } from '../../src/vehicles/available'
import type { Terrain } from '../../src/world/Terrain'

interface DrawOp {
  op: 'arc' | 'moveTo' | 'lineTo' | 'fill' | 'stroke'
  fillStyle?: string
  strokeStyle?: string
  args?: number[]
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
      clearRect() {},
      beginPath() {},
      closePath() {},
      arc(...args: number[]) { ops.push({ op: 'arc', args }) },
      moveTo(...args: number[]) { ops.push({ op: 'moveTo', args }) },
      lineTo(...args: number[]) { ops.push({ op: 'lineTo', args }) },
      fill() { ops.push({ op: 'fill', fillStyle: String(ctx.fillStyle) }) },
      stroke() { ops.push({ op: 'stroke', strokeStyle: String(ctx.strokeStyle) }) },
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

const ALL_KINDS: readonly LandmarkKind[] = [
  'base',
  'sanctuary',
  'shipwreck',
  'monument',
  'grove',
  'cavern',
  'spring',
  'ramp',
  'minor',
]

describe('minimap 3-tier landmark classification and rim clamping (#557)', () => {
  it('classifies every subtype into its exact tier with safe legacy fallback', () => {
    expect(landmarkTier('base')).toBe(1)
    expect(landmarkTier('sanctuary')).toBe(1)
    expect(landmarkTier('shipwreck')).toBe(2)
    expect(landmarkTier('monument')).toBe(2)
    expect(landmarkTier('grove')).toBe(2)
    expect(landmarkTier('cavern')).toBe(2)
    expect(landmarkTier('spring')).toBe(3)
    expect(landmarkTier('ramp')).toBe(3)
    expect(landmarkTier('minor')).toBe(3)
    expect(landmarkTier(undefined)).toBe(2)
    expect(classifyLandmark(undefined)).toEqual({
      kind: 'monument',
      tier: 2,
      defaultColor: LANDMARK_DEFAULT_COLORS.monument,
    })
  })

  it('keeps Tier 1 and Tier 2 rim pointers visible planet-wide while clamping Tier 3 to local range', () => {
    const size = 2048
    const rimDistance = (RIM * size) / 2
    const farthest = size * Math.SQRT1_2

    // Tier 1 stays full strength everywhere on the planet.
    expect(landmarkRimFade(1, rimDistance * 1.1, rimDistance, farthest)).toBe(1)
    expect(landmarkRimFade(1, farthest, rimDistance, farthest)).toBe(1)

    // Tier 2 stays clearly visible planet-wide, brighter when closer.
    const t2Near = landmarkRimFade(2, rimDistance * 1.1, rimDistance, farthest)
    const t2Far = landmarkRimFade(2, farthest, rimDistance, farthest)
    expect(t2Near).toBeGreaterThan(t2Far)
    expect(t2Far).toBeGreaterThanOrEqual(0.7)

    // Tier 3 shows a subtle local tick just past the rim and disappears cleanly beyond TIER3_RIM_RANGE.
    const t3Local = landmarkRimFade(3, rimDistance * 1.2, rimDistance, farthest)
    const t3Cutoff = landmarkRimFade(3, rimDistance * TIER3_RIM_RANGE, rimDistance, farthest)
    const t3Far = landmarkRimFade(3, farthest, rimDistance, farthest)
    expect(t3Local).toBeGreaterThan(0.2)
    expect(t3Local).toBeLessThan(0.75)
    expect(t3Cutoff).toBe(0)
    expect(t3Far).toBe(0)
  })

  it('applies personal filters to both the map and rim without hiding a sibling with the same icon', () => {
    const { minimap, marksOps, cleanup } = createMinimapHarness()
    const saved = [mapSelf, mapRim, personal.arch, personal.monument, personal.cavern, personal.sea, mapSurface.roads]
    const previous = saved.map(p => p.value)
    try {
      params.set(mapSelf.def.id, false)
      params.set(mapRim.def.id, true)
      params.set(personal.monument.def.id, true)
      params.set(personal.arch.def.id, false)
      let now = 0
      const draws = (x: number, landmark: LandmarkKind, feature?: MapEntity['feature']) => {
        marksOps.length = 0
        minimap.setEntities([{ x, z: 0, heading: 0, color: '#ffffff', kind: 'landmark', landmark, feature }])
        minimap.update(now += 200)
        return marksOps.length > 0
      }
      for (const x of [0, 490]) {
        expect(draws(x, 'monument', 'arch')).toBe(false)
        expect(draws(x, 'monument')).toBe(true)
      }
      params.set(mapRim.def.id, false)
      expect(draws(490, 'monument')).toBe(false)
      expect(draws(0, 'monument')).toBe(true)
      params.set(personal.cavern.def.id, false)
      params.set(personal.sea.def.id, true)
      expect(draws(0, 'cavern', 'sea')).toBe(false)
      params.set(personal.cavern.def.id, true)
      expect(draws(0, 'cavern', 'sea')).toBe(true)
      const revision = minimap.element.dataset.revision
      params.set(personal.sea.def.id, false)
      expect(draws(0, 'cavern', 'sea')).toBe(false)
      expect(minimap.element.dataset.revision).toBe(revision)
      params.set(mapSurface.roads.def.id, !mapSurface.roads.value)
      expect(minimap.needsTerrainBake).toBe(true)
    } finally {
      saved.forEach((p, i) => params.set(p.def.id, previous[i]))
      cleanup()
    }
  })

  it('keeps personal switches in Settings and out of room snapshots', () => {
    const defs = params.all().map(p => p.def as PropertyDef)
    const settings = buildTree(defs).find(s => s.id === 'performance')!
    const part = settings.parts.find(p => p.title === 'Minimap')!
    const ids = part.groups.flatMap(g => g.properties.map(p => p.id))
    const client = params.snapshot('client')
    const world = params.snapshot('world')
    expect(ids).toContain(mapVisible.def.id)
    for (const def of defs.filter(d => d.id.startsWith('hud.map'))) {
      expect(ids).toContain(def.id)
      expect(client[def.id]).toBeDefined()
      expect(world[def.id]).toBeUndefined()
    }
    expect(ids).not.toContain(mapShow.def.id)
  })

  it('draws distinct vector glyphs per subtype inside the rim and distinct rim pointers outside', () => {
    const { minimap, marksOps, cleanup } = createMinimapHarness(1000)
    try {
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#ffffff', self: true })

      let now = 1000
      const signature = (entity: MapEntity): string => {
        marksOps.length = 0
        minimap.setEntities([entity])
        now += 200
        minimap.update(now)
        // Exclude the player's own self dart by counting total ops and colors on this single landmark.
        const arcs = marksOps.filter(o => o.op === 'arc').length
        const lines = marksOps.filter(o => o.op === 'lineTo').length
        const fills = [...new Set(marksOps.filter(o => o.op === 'fill').map(o => o.fillStyle?.toLowerCase()))].sort().join(',')
        const strokes = [...new Set(marksOps.filter(o => o.op === 'stroke').map(o => o.strokeStyle?.toLowerCase()))].sort().join(',')
        return `a=${arcs}|l=${lines}|f=${fills}|s=${strokes}`
      }

      // Inside rim: every subtype renders a real vector glyph with distinct structural signature.
      const insideSigs = new Map<LandmarkKind, string>()
      for (const kind of ALL_KINDS) {
        insideSigs.set(kind, signature({
          x: 60, z: -40, heading: 0.4, color: LANDMARK_DEFAULT_COLORS[kind], kind: 'landmark', landmark: kind,
        }))
      }
      // Every subtype must have its own distinct draw signature inside the map.
      expect(new Set(insideSigs.values()).size).toBe(ALL_KINDS.length)
      // Cavern portal arch specifically includes the dark cavern mouth cutout.
      expect(insideSigs.get('cavern')).toContain('#0d0a1a')

      // Rim arrows at far planetary distance (x = 400, z = 380 on a 1000 m world: dist = 551.5 m,
      // rimDistance = 385 m, TIER3_RIM_RANGE * rimDistance = 508.2 m).
      // Tier 1 & Tier 2 all render distinct rim pointers across the planet.
      const rimFarSigs = new Map<LandmarkKind, string>()
      for (const kind of ['base', 'sanctuary', 'shipwreck', 'monument', 'grove', 'cavern'] as const) {
        rimFarSigs.set(kind, signature({
          x: 400, z: 380, heading: 0, color: LANDMARK_DEFAULT_COLORS[kind], kind: 'landmark', landmark: kind,
        }))
      }
      // Tier 2 subtypes all have distinct rim arrow shapes/colors (shipwreck, monument, grove, cavern).
      const tier2RimSet = new Set(['shipwreck', 'monument', 'grove', 'cavern'].map(k => rimFarSigs.get(k as LandmarkKind)))
      expect(tier2RimSet.size).toBe(4)
      expect(rimFarSigs.get('cavern')).toContain('#0d0a1a')
      // Tier 1 base/sanctuary draws its bold double-chevron pointer (more polygon vertices than Tier 2 single arrows).
      marksOps.length = 0
      minimap.setEntities([{ x: 400, z: 380, heading: 0, color: LANDMARK_DEFAULT_COLORS.base, kind: 'landmark', landmark: 'base' }])
      now += 200
      minimap.update(now)
      const baseFarOps = marksOps.length
      marksOps.length = 0
      minimap.setEntities([])
      now += 200
      minimap.update(now)
      const selfOnlyOps = marksOps.length
      expect(baseFarOps).toBeGreaterThan(selfOnlyOps + 10)

      // Tier 3 renders a subtle local rim tick just past the rim (420 m < 508.2 m),
      // and renders ZERO extra draw ops beyond TIER3_RIM_RANGE (551.5 m > 508.2 m).
      for (const kind of ['spring', 'ramp', 'minor'] as const) {
        marksOps.length = 0
        minimap.setEntities([{ x: 420, z: 0, heading: 0, color: LANDMARK_DEFAULT_COLORS[kind], kind: 'landmark', landmark: kind }])
        now += 200
        minimap.update(now)
        expect(marksOps.length).toBeGreaterThan(selfOnlyOps)

        marksOps.length = 0
        minimap.setEntities([{ x: 400, z: 380, heading: 0, color: LANDMARK_DEFAULT_COLORS[kind], kind: 'landmark', landmark: kind }])
        now += 200
        minimap.update(now)
        expect(marksOps.length).toBe(selfOnlyOps)
      }
    } finally {
      cleanup()
    }
  })

  it('toggles DOM visibility cleanly via Minimap.setVisible', () => {
    const { minimap, cleanup } = createMinimapHarness(600)
    try {
      expect(minimap.isVisible).toBe(true)
      expect(minimap.element.hidden).toBe(false)
      minimap.setVisible(false)
      expect(minimap.isVisible).toBe(false)
      expect(minimap.element.hidden).toBe(true)
      minimap.setVisible(true)
      expect(minimap.isVisible).toBe(true)
      expect(minimap.element.hidden).toBe(false)
    } finally {
      cleanup()
    }
  })
})

describe('host world minimap controls and full-visibility session override (#557)', () => {
  beforeEach(() => {
    params.set(mapShow.def.id, true)
    params.set(mapBases.def.id, true)
    params.set(mapLandmarks.def.id, true)
    params.set(mapMinorFeatures.def.id, true)
    params.set(mapPlayers.def.id, true)
    setCreatorSession(null)
  })

  afterEach(() => {
    params.set(mapShow.def.id, true)
    params.set(mapBases.def.id, true)
    params.set(mapLandmarks.def.id, true)
    params.set(mapMinorFeatures.def.id, true)
    params.set(mapPlayers.def.id, true)
    setCreatorSession(null)
  })

  it('defaults all five minimap controls to on for every player', () => {
    setCreatorSession(false)
    expect(hasCreatorAccess()).toBe(false)
    expect(effectiveMapShow(hasCreatorAccess())).toBe(true)
    expect(effectiveMapLayers(hasCreatorAccess())).toEqual({
      show: true,
      bases: true,
      landmarks: true,
      minorFeatures: true,
      players: true,
    })
  })

  it('strictly enforces host world restrictions for regular players', () => {
    setCreatorSession(false)
    params.set(mapBases.def.id, false)
    params.set(mapMinorFeatures.def.id, false)
    params.set(mapPlayers.def.id, false)

    const layers = effectiveMapLayers(hasCreatorAccess())
    expect(layers).toEqual({
      show: true,
      bases: false,
      landmarks: true,
      minorFeatures: false,
      players: false,
    })
    expect(shouldShowLandmark('base', layers)).toBe(false)
    expect(shouldShowLandmark('sanctuary', layers)).toBe(false)
    expect(shouldShowLandmark('shipwreck', layers)).toBe(true)
    expect(shouldShowLandmark('monument', layers)).toBe(true)
    expect(shouldShowLandmark('grove', layers)).toBe(true)
    expect(shouldShowLandmark('cavern', layers)).toBe(true)
    expect(shouldShowLandmark('spring', layers)).toBe(false)
    expect(shouldShowLandmark('ramp', layers)).toBe(false)
    expect(shouldShowLandmark('minor', layers)).toBe(false)

    // Turning off map.show hides the entire minimap and all landmark layers for regular players.
    params.set(mapShow.def.id, false)
    params.set(mapLandmarks.def.id, false)
    expect(effectiveMapShow(hasCreatorAccess())).toBe(false)
    const hidden = effectiveMapLayers(hasCreatorAccess())
    expect(hidden).toEqual({
      show: false,
      bases: false,
      landmarks: false,
      minorFeatures: false,
      players: false,
    })
    for (const kind of ALL_KINDS) expect(shouldShowLandmark(kind, hidden)).toBe(false)
  })

  it('always displays minimap and all layers for an authenticated full-visibility session even when host disables everything', () => {
    params.set(mapShow.def.id, false)
    params.set(mapBases.def.id, false)
    params.set(mapLandmarks.def.id, false)
    params.set(mapMinorFeatures.def.id, false)
    params.set(mapPlayers.def.id, false)

    setCreatorSession(true)
    expect(hasCreatorAccess()).toBe(true)
    expect(effectiveMapShow(hasCreatorAccess())).toBe(true)
    const override = effectiveMapLayers(hasCreatorAccess())
    expect(override).toEqual({
      show: true,
      bases: true,
      landmarks: true,
      minorFeatures: true,
      players: true,
    })
    for (const kind of ALL_KINDS) expect(shouldShowLandmark(kind, override)).toBe(true)
  })

  it('places all five map.* controls in the World Inspector Minimap section with clean public descriptions', () => {
    const mapIds = [mapShow.def.id, mapBases.def.id, mapLandmarks.def.id, mapMinorFeatures.def.id, mapPlayers.def.id]
    const defs = params.all().map(p => p.def as PropertyDef)
    const tree = buildTree(defs)
    const world = tree.find(s => s.id === 'world')!
    const minimapPart = world.parts.find(p => p.title === 'Minimap')
    expect(minimapPart).toBeDefined()
    const idsInPart = minimapPart!.groups.flatMap(g => g.properties.map(p => p.id))
    for (const id of mapIds) {
      expect(idsInPart).toContain(id)
      const desc = DESCRIPTIONS[id]
      expect(desc && desc.length > 10).toBe(true)
      // Public copy hygiene: never mention admin/creator access or keys in descriptions or labels.
      expect(desc).not.toMatch(/admin|creator|key/i)
      expect(params.get(id)!.def.label).not.toMatch(/admin|creator|key/i)
    }
  })
})
