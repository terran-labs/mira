import type { Object3D } from 'three/webgpu'
import type { BuggySkin } from './BuggySkin'

/**
 * A generated skin needs its parent during assembly to register detail callbacks.
 * Keep it hidden until the wheels are positioned. One wait covers all attempts,
 * including a fresh build in the same turn after a transient failure.
 */
export function mountSkin(
  parent: Object3D,
  factory: () => BuggySkin,
  stage: (skin: BuggySkin | null) => void,
  finish: (skin: BuggySkin) => void,
  publish?: (show: () => void) => Promise<boolean>,
) {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let settle: (ok: boolean) => void
  const ready = new Promise<boolean>(resolve => { settle = resolve })

  async function attempt(index: number): Promise<void> {
    let skin: BuggySkin | undefined
    try {
      skin = factory()
      skin.object.visible = false
      parent.add(skin.object)
      stage(skin)
      await skin.ready
      if (cancelled) return
      const ready = skin
      const show = () => {
        if (cancelled) return
        finish(ready)
        if (ready.ownLamps) parent.userData.ownLamps = true
        ready.object.visible = true
        settle(true)
      }
      if (!publish) show()
      else if (!await publish(show)) settle(false)
    } catch (error) {
      if (cancelled) return
      console.warn('Vehicle skin failed to mount', error)
      stage(null)
      skin?.object.removeFromParent()
      skin?.dispose()
      if (index === 0) void attempt(1)
      else if (index < 5) timer = setTimeout(() => void attempt(index + 1), 500 * 2 ** (index - 1))
      else settle(false)
    }
  }
  void attempt(0)
  return {
    ready,
    cancel() {
      cancelled = true
      clearTimeout(timer)
      settle(false)
    },
  }
}
