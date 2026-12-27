/**
 * Minimap 3-tier landmark symbolism, vehicle-only rim indicators,
 * host world layer controls, and authenticated full-visibility override (#557).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { whaleSharkDrawn } from '../../shared/whaleSharkParams'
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
  classifyLandmark,
  type MapEntity,
} from '../../src/ui/Minimap'
import {
  mapBots, mapCutaway, mapFlares, mapHill, mapLandmarks as personal,
  mapPlayers as personalPlayers, mapRim, mapSelf, mapSurfBreaks, mapSurface, mapVisible, mapWhaleSharks,
} from '../../src/ui/minimapLayers'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { buildTree, type PropertyDef } from '../../src/ui/inspector/model'
import { hasCreatorAccess, setCreatorSession } from '../../src/vehicles/available'
import type { Terrain } from '../../src/world/Terrain'
import { activeWhaleSharks, setActiveWhaleSharks } from '../../src/world/water/whaleSharks/active'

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
      scale() {},
      save() {},
      restore() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      arc(...args: number[]) { ops.push({ op: 'arc', args }) },
      moveTo(...args: number[]) { ops.push({ op: 'moveTo', args }) },
      lineTo(...args: number[]) { ops.push({ op: 'lineTo', args }) },
      quadraticCurveTo() {},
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
  'skyfloor',
  'monument',
  'grove',
  'cavern',
  'spring',
  'ramp',
  'minor',
]

describe('minimap landmark classification and rim visibility (#557)', () => {
  it('classifies every subtype into its exact tier with safe legacy fallback', () => {
    expect(landmarkTier('base')).toBe(1)
    expect(landmarkTier('sanctuary')).toBe(1)
    expect(landmarkTier('shipwreck')).toBe(2)
    expect(landmarkTier('skyfloor')).toBe(2)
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

  it('applies personal landmark filters without hiding a sibling with the same icon', () => {
    const { minimap, marksOps, cleanup } = createMinimapHarness()
    const saved = [mapSelf, mapRim, personal.arch, personal.monument, mapCutaway, personal.sea, mapSurface.roads]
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
      expect(draws(0, 'monument', 'arch')).toBe(false)
      expect(draws(0, 'monument')).toBe(true)
      expect(draws(490, 'monument')).toBe(false)
      // Even a stale cavern entity must never add an entrance icon or a distant arrow.
      const revision = minimap.element.dataset.revision
      params.set(personal.sea.def.id, true)
      for (const enabled of [true, false]) {
        params.set(mapCutaway.def.id, enabled)
        for (const x of [0, 490]) {
          expect(draws(x, 'cavern')).toBe(false)
          expect(draws(x, 'cavern', 'sea')).toBe(false)
        }
      }
      params.set(mapRim.def.id, false)
      expect(draws(490, 'monument')).toBe(false)
      expect(draws(0, 'monument')).toBe(true)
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

  it('draws distinct vector glyphs for landmark subtypes inside the rim', () => {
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

      const iconKinds = ALL_KINDS.filter(kind => kind !== 'cavern')
      const insideSigs = new Map<LandmarkKind, string>()
      for (const kind of iconKinds) {
        insideSigs.set(kind, signature({
          x: 60, z: -40, heading: 0.4, color: LANDMARK_DEFAULT_COLORS[kind], kind: 'landmark', landmark: kind,
        }))
      }
      expect(new Set(insideSigs.values()).size).toBe(iconKinds.length)
    } finally {
      cleanup()
    }
  })

  it('leaves nothing of the sky floor mark under the guide marker, and brings it back after (#1089)', () => {
    const { minimap, marksOps, cleanup } = createMinimapHarness(1000)
    try {
      let now = 1000
      const drawn = (entities: MapEntity[]) => { marksOps.length = 0; minimap.setEntities(entities); minimap.update(now += 200); return marksOps.slice() }
      const mark: MapEntity = { x: 60, z: -40, heading: 0, color: LANDMARK_DEFAULT_COLORS.skyfloor, kind: 'landmark', landmark: 'skyfloor' }
      minimap.setGuide({ x: 60, z: -40 })
      const guideAlone = drawn([])
      expect(drawn([mark])).toEqual(guideAlone)
      expect(drawn([{ ...mark, x: 90 }]).length).toBeGreaterThan(guideAlone.length)
      minimap.setGuide(null)
      expect(drawn([mark]).length).toBeGreaterThan(drawn([]).length)
    } finally { cleanup() }
  })

  it('keeps non-vehicles out of rim drawing and layout while respecting vehicle preferences', () => {
    const { minimap, marksOps, cleanup } = createMinimapHarness()
    const saved = [mapSelf, mapRim, personalPlayers, mapBots, mapHill, mapFlares, mapSurfBreaks]
    const previous = saved.map(p => p.value)
    try {
      for (const p of saved) params.set(p.def.id, p !== mapSelf)
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#ffffff', self: true })
      let now = 0
      const draw = (entities: readonly MapEntity[]): DrawOp[] => {
        marksOps.length = 0
        minimap.setEntities(entities)
        minimap.update(now += 200)
        return marksOps.slice()
      }
      const edge = RIM * 500
      const marker = { x: edge + 1, z: 0, heading: 0, color: '#4ef2e8' }
      const person: MapEntity = { ...marker, kind: 'person' }
      const bot: MapEntity = { ...marker, kind: 'bot', color: '#ffd966' }
      const nonVehicles: MapEntity[] = [
        ...ALL_KINDS.map((landmark): MapEntity => ({ ...marker, kind: 'landmark', landmark })),
        { ...marker, kind: 'zone' },
        { ...marker, kind: 'flare' },
        { ...marker, kind: 'surf' },
      ]
      const empty = draw([])
      const personOnly = draw([person])
      const botOnly = draw([bot])
      expect(personOnly).not.toEqual(empty)
      expect(botOnly).not.toEqual(empty)
      expect(draw(nonVehicles)).toEqual(empty)
      for (const kind of ['zone', 'flare', 'surf'] as const) {
        expect(draw([{ ...marker, kind, x: edge - 1 }])).not.toEqual(empty)
      }
      const pair = draw([person, bot])
      expect(draw([person, ...nonVehicles, bot])).toEqual(pair)
      const crowd = [person, ...Array.from({ length: 8 }, (_, i) => ({ ...bot, z: i - 4 }))]
      const crowdOnly = draw(crowd)
      expect(draw([...nonVehicles, ...crowd])).toEqual(crowdOnly)

      params.set(personalPlayers.def.id, false)
      expect(draw([person, bot])).toEqual(botOnly)
      params.set(personalPlayers.def.id, true)
      params.set(mapBots.def.id, false)
      expect(draw([person, bot])).toEqual(personOnly)
      params.set(mapBots.def.id, true)
      params.set(mapRim.def.id, false)
      expect(draw([person, bot])).toEqual(empty)
      expect(draw([{ ...person, x: edge - 1 }, { ...bot, x: edge - 1 }])).not.toEqual(empty)
    } finally {
      saved.forEach((p, i) => params.set(p.def.id, previous[i]))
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

it('shows live whale sharks with zero mesh budget, only inside the map and while enabled (#750)', () => {
  vi.stubGlobal('Path2D', class {})
  const { minimap, marksOps, cleanup } = createMinimapHarness()
  const previous = { active: activeWhaleSharks, drawn: whaleSharkDrawn.value, marks: mapWhaleSharks.value }
  const position = { x: 80, z: 0, mood: 'pod' as const }
  const family = { members: [{ adult: false }] }
  const source = {
    clock: { t: 0 },
    currentPlan: () => ({ size: 1000, families: [family] }),
    mapPositions: () => [position],
  } as unknown as NonNullable<typeof activeWhaleSharks>
  let now = 0
  const sharkDrawn = () => {
    marksOps.length = 0
    minimap.update(now += 200)
    return marksOps.some(op => op.op === 'fill' && op.fillStyle === '#87fff3')
  }
  try {
    expect(mapWhaleSharks.def.default).toBe(true)
    params.set(mapWhaleSharks.def.id, mapWhaleSharks.def.default)
    params.set(whaleSharkDrawn.def.id, 0)
    setActiveWhaleSharks(source)
    expect(sharkDrawn()).toBe(true)

    position.x = RIM * 500 + 1
    expect(sharkDrawn()).toBe(false)
    minimap.setSelf({ x: 490, z: 0, heading: 0, color: '#ffffff', self: true })
    position.x = -490
    expect(sharkDrawn()).toBe(true)

    params.set(mapWhaleSharks.def.id, false)
    expect(sharkDrawn()).toBe(false)
    params.set(mapWhaleSharks.def.id, true)
    expect(sharkDrawn()).toBe(true)
    setActiveWhaleSharks(null)
    expect(sharkDrawn()).toBe(false)
  } finally {
    setActiveWhaleSharks(previous.active)
    params.set(whaleSharkDrawn.def.id, previous.drawn)
    params.set(mapWhaleSharks.def.id, previous.marks)
    cleanup()
    vi.unstubAllGlobals()
  }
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
