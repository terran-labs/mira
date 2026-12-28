/**
 * Wave 37B (#151): Lazy Minimap terrain bake, adaptive shoreline supersampling in
 * heightPixels(), deferred hidden PerformancePanel DOM rendering, and Shell clearControls guard.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Minimap, MAP_LUMA, heightPixels } from '../../src/ui/Minimap'
import { PerformancePanel } from '../../src/ui/PerformancePanel'
import type { PerformanceSnapshot, PerformanceSource } from '../../src/core/performance'
import type { QualitySource, QualityState } from '../../src/core/quality'
import type { Terrain } from '../../src/world/Terrain'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { bakeMapColours, MAP_GRID } from '../../src/world/terrain/mapColours'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { PLANETS } from '../../src/world/planetRecipes'
import { wrapCoord } from '../../shared/wrap'

type MapTerrain = Pick<Terrain, 'size' | 'heightAt' | 'mapColourAt' | 'liquidKindAt'>

function referenceUniform4x(terrain: MapTerrain, pixels: number): Uint8ClampedArray {
  const heights = new Float32Array(pixels * pixels)
  const invPixels = 1 / pixels, size = terrain.size
  let min = Infinity, max = -Infinity
  for (let z = 0; z < pixels; z++) {
    const wz = ((z + 0.5) * invPixels - 0.5) * size
    const row = z * pixels
    for (let x = 0; x < pixels; x++) {
      const value = terrain.heightAt(((x + 0.5) * invPixels - 0.5) * size, wz)
      const h = Number.isFinite(value) ? value : 0
      heights[row + x] = h
      if (h < min) min = h
      if (h > max) max = h
    }
  }
  const out = new Uint8ClampedArray(pixels * pixels * 4)
  const step = size * invPixels
  const invRelief = 1 / (step * 6), q = step * 0.25, inv255 = 1 / 255
  const top = MAP_LUMA[1] / 1.2, lumaLo = MAP_LUMA[0], lumaHi = MAP_LUMA[1]
  const maxIdx = pixels - 1
  for (let z = 0; z < pixels; z++) {
    const wz = ((z + 0.5) * invPixels - 0.5) * size
    const row = z * pixels
    const prevRow = (z > 0 ? z - 1 : 0) * pixels
    const nextRow = (z < maxIdx ? z + 1 : maxIdx) * pixels
    for (let x = 0; x < pixels; x++) {
      const i = row + x
      const dx = heights[row + (x < maxIdx ? x + 1 : maxIdx)] - heights[row + (x > 0 ? x - 1 : 0)]
      const dz = heights[nextRow + x] - heights[prevRow + x]
      const relief = (dx + dz) * invRelief, wx = ((x + 0.5) * invPixels - 0.5) * size
      const liquid = terrain.liquidKindAt?.(wx, wz) ?? null
      const c0 = terrain.mapColourAt!(wx - q, wz - q), c1 = terrain.mapColourAt!(wx + q, wz - q)
      const c2 = terrain.mapColourAt!(wx - q, wz + q), c3 = terrain.mapColourAt!(wx + q, wz + q)
      let r = (((c0 >> 16) & 255) + ((c1 >> 16) & 255) + ((c2 >> 16) & 255) + ((c3 >> 16) & 255)) * 0.25
      let g = (((c0 >> 8) & 255) + ((c1 >> 8) & 255) + ((c2 >> 8) & 255) + ((c3 >> 8) & 255)) * 0.25
      let b = ((c0 & 255) + (c1 & 255) + (c2 & 255) + (c3 & 255)) * 0.25
      let luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) * inv255
      if (luma > top) { const fit = top / luma; r *= fit; g *= fit; b *= fit }
      else if (luma < lumaLo) { const lift = (lumaLo - luma) * 255; r += lift; g += lift; b += lift }
      const shade = liquid ? Math.max(0.9, Math.min(1.08, 1 + relief * 0.15)) : Math.max(0.45, Math.min(1.3, 1 + relief))
      r *= shade; g *= shade; b *= shade
      luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) * inv255
      if (luma > lumaHi) { const fit = lumaHi / luma; r *= fit; g *= fit; b *= fit }
      const o = i * 4
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255
    }
  }
  return out
}

function createMinimapDom() {
  const prevDocument = globalThis.document
  const prevWindow = globalThis.window
  const makeEl = (tag: string) => {
    const styleMap = new Map<string, string>()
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
      arc() {},
      moveTo() {},
      lineTo() {},
      fill() {},
      stroke() {},
      drawImage() {},
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      createRadialGradient: () => ({ addColorStop() {} }),
      fillRect() {},
    }
    return {
      tagName: tag.toUpperCase(),
      hidden: false,
      className: '',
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
      getContext: tag === 'canvas' ? () => ctx : undefined,
    }
  }
  ;(globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => makeEl(tag) }
  ;(globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 }
  return {
    parent: makeEl('div') as unknown as HTMLElement,
    cleanup() {
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Wave 37B: lazy Minimap terrain bake and adaptive supersampling (#151)', () => {
  it('defers terrain height/colour sampling out of new Minimap() until warmTerrain() or update()', () => {
    const dom = createMinimapDom()
    try {
      let heightCalls = 0, liquidCalls = 0, colourCalls = 0
      const regenHolder: { cb: (() => void) | null } = { cb: null }
      const terrain = {
        size: 600,
        heightAt() { heightCalls++; return 0 },
        liquidKindAt() { liquidCalls++; return null },
        mapColourAt() { colourCalls++; return 0x447744 },
        mapColourKey() { return 'v1' },
        onRegenerate(cb: () => void) { regenHolder.cb = cb; return () => { regenHolder.cb = null } },
      } as unknown as Terrain

      const minimap = new Minimap(terrain, dom.parent)
      expect(minimap.needsTerrainBake).toBe(true)
      expect(heightCalls).toBe(0)
      expect(liquidCalls).toBe(0)
      expect(colourCalls).toBe(0)
      expect(minimap.element.dataset.revision).toBeUndefined()

      // warmTerrain() bakes once (e.g. during async entry shader compilation).
      minimap.warmTerrain()
      expect(minimap.needsTerrainBake).toBe(false)
      const oneBake = heightCalls
      expect(oneBake).toBeGreaterThan(0)
      expect(liquidCalls).toBeGreaterThan(0)
      expect(colourCalls).toBeGreaterThan(0)
      expect(minimap.element.dataset.revision).toBe('1')

      // Repeated warmTerrain() and first update() do not rebake.
      minimap.warmTerrain()
      minimap.update(1000)
      expect(heightCalls).toBe(oneBake)

      // Terrain regeneration marks dirty lazily without blocking while hidden.
      regenHolder.cb?.()
      expect(minimap.needsTerrainBake).toBe(true)
      expect(heightCalls).toBe(oneBake)

      // Next visible update() rebakes automatically.
      minimap.update(2000)
      expect(minimap.needsTerrainBake).toBe(false)
      expect(heightCalls).toBe(2 * oneBake)
      expect(minimap.element.dataset.revision).toBe('2')

      minimap.dispose()
    } finally {
      dom.cleanup()
    }
  })

  it('remakes the map after a brush stroke in slices, and shows it whole (#542)', () => {
    const dom = createMinimapDom()
    try {
      let heightCalls = 0, listener: () => void | Iterable<undefined> = () => {}
      const minimap = new Minimap({
        size: 600, heightAt() { heightCalls++; return 0 },
        regeneratedByReshape: () => true,
        onRegenerate(cb: typeof listener) { listener = cb; return () => {} },
      } as unknown as Terrain, dom.parent)
      minimap.warmTerrain()
      const oneBake = heightCalls, shown = () => minimap.element.dataset.revision

      const work = (listener() as Iterable<undefined>)[Symbol.iterator]()
      work.next()
      expect(heightCalls - oneBake, 'the first slice is a small part of the ground').toBeLessThan(oneBake / 50)
      minimap.update(1000)
      expect(shown(), 'the old map stays up meanwhile').toBe('1')
      while (!work.next().done);
      expect(heightCalls).toBe(2 * oneBake)
      expect(shown()).toBe('2')

      // Another world arrives while a stroke's map is being made: the stroke's must not cover it.
      const late = (listener() as Iterable<undefined>)[Symbol.iterator]()
      late.next()
      ;(minimap as unknown as { terrainDirty: boolean }).terrainDirty = true
      minimap.update(3000)
      expect(shown()).toBe('3')
      while (!late.next().done);
      expect(shown()).toBe('3')
      minimap.dispose()
    } finally {
      dom.cleanup()
    }
  })

  it('matches a uniformly supersampled map closely', () => {
    const preset = PLANETS.find(p => p.id === 'archipelago')!
    const base = defaultTerrainSettings()
    const v = preset.values as Record<string, number>
    const data = generateTerrain(4, {
      ...base,
      kind: v['terrain.kind'] ?? base.kind,
      look: v['terrain.look'] ?? base.look,
      dry: v['terrain.dry'] ?? base.dry,
      landShare: v['terrain.landShare'] ?? base.landShare,
      volcanoHeight: v['terrain.volcanoHeight'] ?? base.volcanoHeight,
      massifStyle: v['terrain.massifStyle'] ?? base.massifStyle,
    })
    const sampler = new HeightSampler(data)
    const sea = v['water.seaLevel'] ?? 0
    const seaLava = (v['world.seaKind'] ?? 1) === 0
    const snow = v['terrain.snowHeight'] ?? 95
    const mapGrid = bakeMapColours(data, sampler, { sea, lava: seaLava, frozen: false, snow })
    const size = data.size, half = size * 0.5, invSize = 1 / size
    let mapCalls = 0
    const terrain: MapTerrain = {
      size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      liquidKindAt: (x: number, z: number) => {
        const wx = x >= -half && x < half ? x : wrapCoord(x, size)
        const wz = z >= -half && z < half ? z : wrapCoord(z, size)
        const h = sampler.heightAt(wx, wz)
        if (h <= sea) return seaLava ? 'lava' : 'water'
        return lavaSurfaceAt(data.lava, wx, wz, sea) > h ? 'water' : null
      },
      mapColourAt: (x: number, z: number) => {
        mapCalls++
        const wx = x >= -half && x < half ? x : wrapCoord(x, size)
        const wz = z >= -half && z < half ? z : wrapCoord(z, size)
        const ix = Math.min(MAP_GRID - 1, Math.floor((wx * invSize + 0.5) * MAP_GRID))
        const iz = Math.min(MAP_GRID - 1, Math.floor((wz * invSize + 0.5) * MAP_GRID))
        return mapGrid[iz * MAP_GRID + ix]
      },
    }

    const ref = referenceUniform4x(terrain, 160)
    mapCalls = 0
    const adapt = heightPixels(terrain, 160)

    // The adaptive bake must stay visually indistinguishable from sampling every pixel four times.
    let sumAbs = 0
    for (let i = 0; i < ref.length; i += 4) {
      sumAbs += (Math.abs(ref[i] - adapt[i]) + Math.abs(ref[i + 1] - adapt[i + 1]) + Math.abs(ref[i + 2] - adapt[i + 2])) / 3
    }
    const meanRgb = sumAbs / (160 * 160)
    expect(meanRgb).toBeLessThan(1.0)
  })
})

describe('Wave 37B: deferred hidden PerformancePanel DOM rendering (#151)', () => {
  it('defers hidden card DOM mutations until opened while keeping recommendation notices live', () => {
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('innerHeight', 844)
    const makeNode = (tag = 'div') => {
      const attrs = new Map<string, string>()
      const children: unknown[] = []
      return {
        tagName: tag.toUpperCase(),
        type: '',
        checked: false,
        hidden: false,
        disabled: false,
        value: '',
        className: '',
        textContent: '',
        firstChild: null as { nodeType: number; data: string } | null,
        childNodes: children,
        dataset: {} as Record<string, string>,
        classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
        addEventListener() {},
        removeEventListener() {},
        setAttribute(k: string, v: string) { attrs.set(k, v) },
        getAttribute(k: string) { return attrs.get(k) ?? null },
        append(...items: unknown[]) { children.push(...items) },
        matches: () => false,
      }
    }
    vi.stubGlobal('document', {
      activeElement: null,
      createElement: (tag: string) => makeNode(tag),
      createTextNode: (data: string) => ({ nodeType: 3, data }),
    })

    let inspectorOpen = false
    const element = { hidden: true, isConnected: true }
    const qualityEl = makeNode('p')
    const qualityDetailEl = makeNode('p')
    const frameLineEl = makeNode('polyline')
    const thermalLineEl = makeNode('polyline')
    const chartEl = makeNode('svg')
    const historyEl = makeNode('p')
    const longFramesEl = makeNode('p')
    const metricListEl = makeNode('dl')
    const recoveryEl = makeNode('p')
    const reloadBtn = makeNode('button')
    const recEl = makeNode('aside')
    recEl.hidden = true
    const recTextEl = makeNode('p')
    const recLowerBtn = makeNode('button')
    const recLowerSpan = makeNode('span')
    const recIgnoreSpan = makeNode('span')
    const recUnlockEl = makeNode('small')
    const select = makeNode('select')
    const capSelect = makeNode('select')
    const levelOfEl = makeNode('small')
    const downBtn = makeNode('button')
    const upBtn = makeNode('button')
    const resetAllBtn = makeNode('button')
    const resRow = makeNode('div')
    const resolutionRange = makeNode('input')
    const resValueEl = makeNode('output')
    const resAutoBtn = makeNode('button')
    const resSizeEl = makeNode('small')

    const perfHolder: { cb: ((s: PerformanceSnapshot) => void) | null } = { cb: null }
    const qualityState: QualityState = {
      level: 3,
      name: 'High',
      auto: true,
      pinned: false,
      rung: 0,
      rungs: 4,
      easing: null,
      boosted: false,
      ceiling: 3,
      postTier: 'lite',
      overrides: {},
      preset: {},
      presetIds: [],
      devicePixelRatio: 2,
      pixelRatio: 1.25,
      resolution: null,
      frameCap: 0,
    }
    const baseSnapshot: PerformanceSnapshot = {
      visible: false,
      quality: { level: 3, rung: 0, rungs: 4, auto: true, pixelRatio: 1.25, post: 1, targetFps: 60 } as PerformanceSnapshot['quality'],
      levelPinned: false,
      qualityReason: 'start',
      qualityChanges: 0,
      qualityLevelChanges: 0,
      history: [{ timeMs: 1000, frameMs: 16.2, p50Ms: 16.1, p90Ms: 16.8, p95Ms: 17.2, physicsMs: 1.4, drawCalls: 42, triangles: 12000, stalls: 0, frames: 60 }],
      recommendation: null,
      displayHz: 60,
      bots: { carried: 2, requested: 2, asked: 2, costly: false },
      environment: { backend: 'webgpu', adapter: 'Pixel GPU', memoryGB: 8, maxTextureSize: 8192, fallbackReason: null, deviceLost: null },
    }
    const source: PerformanceSource = {
      getPerformanceSnapshot: () => baseSnapshot,
      subscribePerformance: cb => { perfHolder.cb = cb; cb(baseSnapshot); return () => { perfHolder.cb = null } },
      setDiagnosticsVisible() {},
      ignoreRecommendation() {},
      lowerRecommendedTier: () => false,
    }
    const quality: Pick<QualitySource, 'qualityLevels'> = {
      qualityLevels: [{ index: 0, name: 'Minimal' }, { index: 3, name: 'High' }],
    }

    const panel = Object.assign(Object.create(PerformancePanel.prototype), {
      element,
      inspector: { get open() { return inspectorOpen }, refreshResets: vi.fn(), revealCard: vi.fn() },
      openRail: vi.fn(),
      quality,
      playing: true,
      captured: false,
      wasVisible: false,
      qualityDirty: false,
      snapshotDirty: false,
      diagnostics: { open: false },
      recommendation: recEl,
      recTextEl,
      recLowerBtn,
      recLowerSpan,
      recIgnoreSpan,
      recUnlockEl,
      recButtons: [],
      select,
      capSelect,
      levelOfEl,
      downBtn,
      upBtn,
      resetAllBtn,
      resRow,
      resAutoSwitch: { set: vi.fn() },
      resManualEl: { hidden: true },
      resolutionRange,
      resValueEl,
      resSizeEl,
      auto: { set: vi.fn() },
      autoReset: { set: vi.fn() },
      resolutionReset: { set: vi.fn() },
      qualityEl,
      qualityDetailEl,
      longFramesEl,
      frameLineEl,
      thermalLineEl,
      chartEl,
      historyEl,
      metricListEl,
      metricRows: new Map(),
      recoveryEl,
      reloadBtn,
      abort: new AbortController(),
    })

    // While closed/hidden, quality + snapshot updates record state without mutating card DOM.
    panel.renderQuality(qualityState)
    panel.configure(source)
    expect(qualityEl.textContent).toBe('')
    expect(select.value).toBe('')
    expect(metricListEl.childNodes.length).toBe(0)

    // Floating recommendation banner still updates and reveals while card is closed.
    perfHolder.cb?.({
      ...baseSnapshot,
      recommendation: { level: 3, targetLevel: 2, observedFps: 24, fewerBots: false, bots: 0 } as PerformanceSnapshot['recommendation'],
    })
    expect(recEl.hidden).toBe(false)
    expect(recTextEl.textContent).toContain('Running slow')
    expect(qualityEl.textContent).toBe('')

    // Receiving a visible diagnostics snapshot while card is still hidden stays deferred until opened.
    perfHolder.cb?.({ ...baseSnapshot, visible: true })
    expect(metricListEl.childNodes.length).toBe(0)

    // Opening the card and flushing immediately populates quality controls, status, chart, and metrics.
    inspectorOpen = true
    element.hidden = false
    panel.flush()
    expect(select.value).toBe('3')
    expect(qualityEl.textContent).toBe('Auto · aiming for 60 fps')
    expect(qualityDetailEl.textContent).toContain('Pixel ratio 1.25')
    expect(historyEl.textContent).toContain('1/120 eligible play samples')
    expect(frameLineEl.getAttribute('points')).not.toBeNull()
    expect(metricListEl.childNodes.length).toBeGreaterThan(0)
  })
})
