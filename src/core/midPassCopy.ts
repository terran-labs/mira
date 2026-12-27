import * as THREE from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { defineParam } from '../../shared/params'
import { deferTextureDispose } from './textureLifecycle'

/**
 * Effects that read the frame as it is being drawn: water refraction (world/water/refraction.ts),
 * the force field's contact glow (vehicles/skins/forceField.ts) and the headlight cones' soft
 * edge (vehicles/effects/cones.ts). Each read is a copy taken in the middle of the scene pass:
 * three ends the pass, copies the colour or the depth (from the multisampled pass at Medium and
 * above, a 4-sample depth texture), and begins the pass again loading every attachment.
 *
 * By the WebGPU rules that is correct, and in Chrome on a Mac it draws cleanly (22 and 23
 * November 2026, no blank frames, cost within noise). It is exactly where an implementation on a
 * tile-based phone GPU could lose a frame: a copy of multisampled depth that fails validation
 * drops the whole frame's command buffer, and an attachment reloaded after the break could come
 * back cleared. The owner saw dozens of black frames a minute on an iPhone on v26.11.2301, and
 * his first black flashes, before refraction, came "more often in complex scenes: bots on
 * screen, lasers", when force fields and headlight cones are on screen. three #34932 (a
 * viewport texture's copy range after a pixel-ratio change failing validation) is a third way
 * these copies can black a frame on a phone whose governor steps the resolution; whether r187
 * carries its fix is recorded beside the commit that added this gate.
 *
 * So until it is proven there, no such copy is made on a WebKit browser or a touch device. The
 * graphs are the same everywhere: a gated node skips its copy and a uniform zeroes what the copy
 * would have fed, so turning this on or off, or a quality change, builds nothing.
 */

/**
 * The player's own switch: make these copies on a device where they are not yet proven, to try
 * a later fix on a phone. Off by default. Client settings are not kept between visits, so no
 * value saved before this existed can turn it on.
 */
export const depthEffectsUnproven = defineParam<boolean>({
  id: 'gfx.depthEffectsUnproven', label: 'Depth effects where not yet proven (phones, tablets, Safari): refraction, force field contact, soft headlight beams', group: 'Graphics', scope: 'client', default: false,
})

/** What decides whether mid-pass copies are proven here. */
export interface CopyDevice { webkit: boolean; touch: boolean }

/**
 * The device, read once. Engine and capability tests, not the user agent string:
 * - WebKit: `GestureEvent` is a WebKit interface, present in Safari on macOS and in every
 *   browser on iOS and iPadOS (all WebKit), absent from Chromium and Gecko.
 * - Touch: the primary pointer is coarse (`(pointer: coarse)`): phones and tablets of any
 *   vendor. A touchscreen laptop keeps a fine primary pointer and counts as desktop.
 */
let device: CopyDevice | undefined
/** Test helper: override or reset cached device detection (`undefined` re-probes `window`). */
export function setCopyDeviceForTest(override?: CopyDevice): void {
  device = override
}
export function copyDevice(): CopyDevice {
  if (device) return device
  const w = typeof window === 'undefined' ? undefined : window
  return device = {
    webkit: !!w && 'GestureEvent' in w,
    touch: !!w && typeof w.matchMedia === 'function' && w.matchMedia('(pointer: coarse)').matches,
  }
}

/**
 * Whether a copy in the middle of the scene pass is proven safe on this kind of device: desktop
 * Chromium-family WebGPU, where it was measured. Lifting this for WebKit or for touch devices
 * needs a run on a real such device with the blank-frame probe showing no blank frame over
 * minutes of Mire (water, force fields and headlights on screen), and its frame cost measured.
 */
export function midPassCopyProven(d: CopyDevice = copyDevice()): boolean {
  return !d.webkit && !d.touch
}

/** Whether these copies are made: proven here, or turned on by the player. */
export function midPassCopyAllowed(d: CopyDevice = copyDevice()): boolean {
  return midPassCopyProven(d) || depthEffectsUnproven.value
}

/** For diagnostics: whether the vehicles' depth effects (contact glow, soft beams) are on. */
export function depthEffectsState(d: CopyDevice = copyDevice()): 'on' | 'off: not yet proven on this device' {
  return midPassCopyAllowed(d) ? 'on' : 'off: not yet proven on this device'
}

/** 1 while the copies are made, 0 while they are skipped: multiplies whatever they feed. */
export const midPassCopyNode = uniform(1).setGroup(renderGroup).onRenderUpdate(() => midPassCopyAllowed() ? 1 : 0)

type Gate = (renderer: THREE.Renderer) => boolean
const allowed: Gate = () => midPassCopyAllowed()

// Share one colour copy and one depth copy per (render target, renderId) across all water
// refraction, force-field, and headlight-cone materials. Every transparent pass after opaque
// geometry has depthWrite=false, so opaque depth is identical across the entire transparent pass,
// and sharing avoids 6+ mid-pass WebGPU render-pass breaks and empty 0-draw passes per frame.
const sharedColorTextures = new WeakMap<object, THREE.Texture>()
const sharedColorRenderId = new WeakMap<object, number>()
const sharedDepthTextures = new WeakMap<object, THREE.Texture>()
const sharedDepthRenderId = new WeakMap<object, number>()
const disposedSharedTextures = new WeakSet<THREE.Texture>()

function attachReferenceDispose(
  reference: THREE.RenderTarget,
  textures: WeakMap<object, THREE.Texture>,
  renderIds: WeakMap<object, number>,
  tex: THREE.Texture,
): void {
  if (typeof reference.addEventListener !== 'function') return
  const onDispose = () => {
    reference.removeEventListener('dispose', onDispose)
    if (textures.get(reference) === tex) textures.delete(reference)
    renderIds.delete(reference)
    disposedSharedTextures.add(tex)
    deferTextureDispose(tex)
  }
  reference.addEventListener('dispose', onDispose)
}

function currentRenderReference(renderer: THREE.Renderer): THREE.RenderTarget | null {
  const target = renderer.getRenderTarget()
  if (target !== null) return target
  return (renderer as unknown as { getCanvasTarget?(): THREE.RenderTarget | null }).getCanvasTarget?.() ?? null
}

/**
 * How many samples the frame has decides how a shader declares its depth: `texture_depth_2d` for one,
 * `texture_depth_multisampled_2d` for more. With the post effects on, the scene is drawn into a target of one
 * sample; with them off, into three's own of four. three keeps a material's shader text under a key that leaves
 * the samples out, so the text written for one was used again for four, the GPU refused the pipeline, and lamp
 * beams, lamp glare and sprites were gone until the effects came back (#1446). So a depth copy adds the samples
 * to its materials' key, and takes the copy of the target being drawn before the text is written.
 */
let drawing: THREE.Renderer | undefined
/** Set by the first frame of many samples. Until then, as on every phone, a closed gate leaves its texture alone. */
let manyMet = false
/** The game's renderer, once it exists: a cache key is asked for without one. */
export function depthCopiesDrawnBy(renderer: THREE.Renderer | undefined): void {
  drawing = renderer
  manyMet = false
}
function manySamples(renderer: THREE.Renderer | undefined): boolean {
  const many = (renderer?.currentSamples ?? 0) > 1
  if (many) manyMet = true
  return many
}

/** The frame's colour, copied at most once per (render target, renderId) when `gate` says so. */
export class GatedViewportTexture extends THREE.ViewportTextureNode {
  gate: Gate = allowed

  override getTextureForReference(reference: THREE.RenderTarget | null = null): THREE.Texture {
    if (reference === null) return super.getTextureForReference(null)
    let tex = sharedColorTextures.get(reference)
    if (!tex) {
      tex = super.getTextureForReference(null).clone()
      sharedColorTextures.set(reference, tex)
      attachReferenceDispose(reference, sharedColorTextures, sharedColorRenderId, tex)
    }
    return tex
  }

  override updateBefore(frame: THREE.NodeFrame): boolean | undefined {
    const renderer = frame.renderer!
    if (!this.gate(renderer)) return undefined
    const reference = currentRenderReference(renderer)
    const key: object = reference ?? renderer
    if (typeof frame.renderId === 'number') {
      if (sharedColorRenderId.get(key) === frame.renderId) {
        this.value = this.getTextureForReference(reference)
        return undefined
      }
      sharedColorRenderId.set(key, frame.renderId)
    }
    return super.updateBefore(frame)
  }

  override clone(): this {
    if (this.value && disposedSharedTextures.has(this.value)) this.value = super.getTextureForReference(null)
    const c = super.clone() as this
    c.gate = this.gate
    return c
  }
}

/** The frame's depth, copied at most once per (render target, renderId) when `gate` says so. */
export class GatedViewportDepthTexture extends THREE.ViewportDepthTextureNode {
  gate: Gate = allowed

  override customCacheKey(): number {
    return super.customCacheKey() + (manySamples(drawing) ? 1 : 0)
  }

  override setup(builder: THREE.NodeBuilder): THREE.Node | null | undefined {
    manySamples(builder.renderer)
    this.follow(builder.renderer)
    return super.setup(builder)
  }

  /** Read the copy that belongs to the target being drawn. */
  private follow(renderer: THREE.Renderer): void {
    if (manyMet || this.gate(renderer)) this.value = this.getTextureForReference(currentRenderReference(renderer))
  }

  override getTextureForReference(reference: THREE.RenderTarget | null = null): THREE.Texture {
    if (reference === null) return super.getTextureForReference(null)
    let tex = sharedDepthTextures.get(reference)
    if (!tex) {
      tex = super.getTextureForReference(null).clone()
      sharedDepthTextures.set(reference, tex)
      attachReferenceDispose(reference, sharedDepthTextures, sharedDepthRenderId, tex)
    }
    return tex
  }

  override updateBefore(frame: THREE.NodeFrame): boolean | undefined {
    const renderer = frame.renderer!
    if (!this.gate(renderer)) {
      if (manyMet) this.follow(renderer)
      return undefined
    }
    const reference = currentRenderReference(renderer)
    const key: object = reference ?? renderer
    if (typeof frame.renderId === 'number') {
      if (sharedDepthRenderId.get(key) === frame.renderId) {
        this.value = this.getTextureForReference(reference)
        return undefined
      }
      sharedDepthRenderId.set(key, frame.renderId)
    }
    return super.updateBefore(frame)
  }

  override clone(): this {
    if (this.value && disposedSharedTextures.has(this.value)) this.value = super.getTextureForReference(null)
    const c = super.clone() as this
    c.gate = this.gate
    return c
  }
}
