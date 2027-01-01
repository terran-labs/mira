/**
 * Travelling weather's picture (#954): a pass the size of the weather map, drawn before the world, that puts the
 * systems over the land where the room's clock says they are (weatherMix.ts mixWeather). Its target is the texture
 * the clouds, their shadows and the air read. The target is drawn only when the systems have gone a step on and
 * something reads it (weatherMap.ts weatherPictureRead), and with the systems standing still there is no pass at all.
 * How long a step that is, weather.pictureSteps says.
 *
 * Its shader is built by `discover`, behind a cover: weatherMap.ts makes the pass as the settings veil goes up, or
 * with the world, before there is any weather to draw. Worlds, targets and sizes come and go without another build:
 * the systems are uniforms, in as many slots as any planet fills.
 *
 * WHICH WAY UP. The target is written the way three.js draws every quad, and is read through a TextureNode like any
 * other. On WebGL 2 a target lies the other way up in memory, and TextureNode turns each read of one by a uniform it
 * sets from the texture bound at that draw. So a shader may be handed the target or a DataTexture, whichever is in
 * use, and nothing here differs between the backends. SkyViewLut.ts rests on the same.
 */
import {
  DataTexture, LinearFilter, NoBlending, NodeMaterial, QuadMesh, RGBAFormat, RenderTarget, RendererUtils, RepeatWrapping,
  UnsignedByteType, Vector2, type Texture, type WebGPURenderer,
} from 'three/webgpu'
import { Fn, float, texture, uniform, uv, vec4 } from 'three/tsl'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import type { MovingWeather } from './movingWeather'
import { CARRY_STEPS, type SystemSlots, mixWeather, slotsOf, systemsAt } from './weatherMix'
import { NODES } from './weatherStateNodes'

type N = any // TSL node

/** The weather map as whoever reads it sees it: laid out on the CPU, or drawn by this pass. */
export type MapTexture = Texture<{ readonly width: number; readonly height: number; readonly data?: unknown }>

export interface WeatherPass {
  readonly texture: MapTexture
  /** The weather to draw from now on. */
  load(weather: Pick<MovingWeather, 'fields' | 'carry'>): void
  /** Build the shader, behind a cover. Draws nothing anybody reads. */
  discover(renderer: WebGPURenderer): void
  /**
   * Bring the target up to the weather's carry, if that has gone a whole `often`th of a cell on from the one it was drawn
   * for. Costs nothing otherwise. Counted in the way gone and not in frames, a change is as big on a slow device as on a fast one.
   */
  draw(renderer: WebGPURenderer, often?: number): void
  dispose(): void
}

// Every input is a linear, wrapping texture from the start: three.js builds another read for a nearest one.
function input(data: Uint8Array, cells: number, name: string): DataTexture {
  const t = new DataTexture(data, cells, cells, RGBAFormat, UnsignedByteType)
  t.wrapS = t.wrapT = RepeatWrapping
  t.minFilter = t.magFilter = LinearFilter
  t.generateMipmaps = false
  t.name = name
  return stampSwappableTexture(t)
}

function output(cells: number): RenderTarget {
  const t = new RenderTarget(cells, cells, {
    depthBuffer: false, format: RGBAFormat, type: UnsignedByteType, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: RepeatWrapping, wrapT: RepeatWrapping, generateMipmaps: false,
  })
  t.texture.name = 'Weather map, travelling'
  stampSwappableTexture(t.texture, false)
  return t
}

const LAND = ['landA', 'landB', 'plume'] as const
/** Every number of every slot as a uniform, and how to hand them another world's. */
function slotUniforms(): { nodes: SystemSlots<N>; set(slots: SystemSlots<number>): void } {
  const none = slotsOf({ lows: [], highs: [], fronts: [], cells: [], plume: null, background: 0 }), kinds = ['lows', 'highs', 'fronts', 'cells'] as const
  const asNodes = (slot: object): Record<string, N> => Object.fromEntries(Object.entries(slot).map(([k, v]) => [k, uniform(v as number)]))
  const nodes = Object.fromEntries(kinds.map(kind => [kind, (none[kind] as object[]).map(asNodes)])) as unknown as SystemSlots<N>
  return {
    nodes,
    set(slots) { for (const kind of kinds) (slots[kind] as object[]).forEach((slot, i) => { for (const [k, v] of Object.entries(slot)) (nodes[kind][i] as Record<string, N>)[k].value = v }) },
  }
}

let _rendererState: unknown

export function createWeatherPass(cells: number): WeatherPass {
  let target = output(cells), weather: Pick<MovingWeather, 'fields' | 'carry'> | null = null
  let drawnX = NaN, drawnZ = NaN, discovered = false, disposed = false
  const maps = LAND.map(name => { const node: N = texture(input(new Uint8Array(4), 1, `Weather ${name}`)); return node })
  const carry = new Vector2(), carryU: N = uniform(carry), plumeU: N = uniform(0), stormU: N = uniform(0), systems = slotUniforms()

  const material = new NodeMaterial()
  material.name = 'Weather map, travelling'
  material.depthTest = material.depthWrite = false
  material.blending = NoBlending
  material.toneMapped = false
  material.fragmentNode = Fn(() => {
    // Each pixel stands on the middle of its own cell, so the land is read exactly.
    const here: N = uv(), [a, b, plume] = maps.map(m => m.sample(here).level(float(0)).toVar())
    const there: N = here.sub(carryU).toVar()
    const t = mixWeather<N>(NODES, {
      between: a.x, field: a.y, up: a.z, windward: a.w,
      shadow: b.x, kind: b.y, moisture: b.z, feed: b.w,
      plumeCover: plume.x, plumeTower: plume.y,
    }, systemsAt<N>(NODES, systems.nodes, there.x, there.y), plumeU, stormU)
    return vec4(t.coverage, t.kind, t.moisture, t.lift)
  })()
  const quad = new QuadMesh(material)
  quad.name = 'Weather map, travelling'

  const render = (renderer: WebGPURenderer) => {
    const mrt = renderer.getMRT()
    _rendererState = RendererUtils.resetRendererState(renderer, _rendererState as never)
    try {
      if (mrt) renderer.setMRT(null)
      // The target is cleared first, though every pixel is written, so that nothing of the old picture is asked for. It is
      // no saving: a Pixel 11 Pro took as long without it (24 December 2026).
      renderer.setRenderTarget(target)
      quad.render(renderer)
      renderer.setRenderTarget(null)
    } finally {
      if (mrt) renderer.setMRT(mrt)
      RendererUtils.restoreRendererState(renderer, _rendererState as never)
    }
  }

  return {
    get texture() { return target.texture as MapTexture },
    load(next) {
      if (disposed) return
      const { fields } = next, n = fields.cells
      weather = next
      // Drawn again at the next draw, whatever the carry.
      drawnX = drawnZ = NaN
      plumeU.value = fields.strength; stormU.value = fields.storm
      systems.set(slotsOf(fields.systems))
      if (target.width !== n) { deferTextureDispose(target); target = output(n) }
      maps.forEach((node, i) => {
        const old = node.value as DataTexture, data = fields[LAND[i]]
        if (old.image.data === data) return
        node.value = input(data, n, old.name)
        deferTextureDispose(old)
      })
    },
    discover(renderer) {
      if (disposed || discovered) return
      discovered = true
      render(renderer)
      // Nothing was drawn if the build is still on its way.
      drawnX = drawnZ = NaN
    },
    draw(renderer, often = CARRY_STEPS) {
      if (disposed || !weather) return
      const { x, z } = weather.carry, dx = x - drawnX, dz = z - drawnZ
      // The carry takes whole steps, and comes round at the tile's edge. A target nobody has drawn yet is NaN away: never less.
      const gone = Math.round(Math.hypot(dx - Math.round(dx), dz - Math.round(dz)) * target.width * CARRY_STEPS)
      if (gone < Math.max(1, CARRY_STEPS / often)) return
      discovered = true
      carry.set(x, z)
      render(renderer)
      drawnX = x; drawnZ = z
    },
    dispose() {
      if (disposed) return
      disposed = true; weather = null
      deferTextureDispose(target)
      for (const node of maps) deferTextureDispose(node.value as DataTexture)
      material.dispose()
    },
  }
}
