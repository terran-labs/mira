import type { Object3D } from 'three/webgpu'
import { beginVehicleShell, shellRetryDelayMs, ShellRetryTimer } from '../../core/vehicleShellStatus'
import type { BuggySkin } from './BuggySkin'

export interface MountSkinOptions {
  /** Vehicle kind reported in warnings and Diagnostics telemetry. */
  kind?: string
  /** Optional gate that defers mounting until the vehicle is unseen (Vehicle.whenUnseen). */
  publish?: (show: () => void) => Promise<boolean>
  /** Invoked immediately after the real shell is visible and the fallback is hidden. */
  onReveal?: () => void
}

/**
 * A generated skin needs its parent during assembly to register detail callbacks.
 * Keep it hidden until the wheels are positioned. Failures retry indefinitely with
 * capped exponential backoff (1s -> 2s -> 4s -> 8s -> 15s) until mounted or cancelled (#2085).
 */
export function mountSkin(
  parent: Object3D,
  factory: () => BuggySkin,
  stage: (skin: BuggySkin | null) => void,
  finish: (skin: BuggySkin) => void,
  publishOrOptions?: ((show: () => void) => Promise<boolean>) | MountSkinOptions,
) {
  const options: MountSkinOptions = typeof publishOrOptions === 'function'
    ? { publish: publishOrOptions }
    : (publishOrOptions ?? {})
  const kind = options.kind ?? 'vehicle'
  const publish = options.publish
  const onReveal = options.onReveal

  let cancelled = false
  let settled = false
  let failures = 0
  let settle!: (ok: boolean) => void
  const ready = new Promise<boolean>(resolve => { settle = resolve })
  const retryTimer = new ShellRetryTimer()
  const shellStatus = beginVehicleShell(kind)

  const finishSettle = (ok: boolean) => {
    if (settled) return
    settled = true
    settle(ok)
  }

  const cleanupSkin = (skin: BuggySkin | undefined) => {
    stage(null)
    skin?.object.removeFromParent()
    skin?.dispose()
  }

  const scheduleRetry = (error: unknown, skin: BuggySkin | undefined) => {
    cleanupSkin(skin)
    if (cancelled) return
    failures++
    console.warn(`Vehicle skin (${kind}) failed to mount (attempt ${failures}); retrying`, error)
    shellStatus.markRetrying(error)
    // Settle the initial covered-body wait so callers awaiting without a timeout never hang during an outage;
    // capped-backoff retries continue in the background until mounted or cancelled (#2085).
    finishSettle(false)
    retryTimer.schedule(shellRetryDelayMs(failures), () => {
      if (!cancelled) void attempt()
    })
  }

  async function attempt(): Promise<void> {
    let skin: BuggySkin | undefined
    try {
      skin = factory()
      skin.object.visible = false
      parent.add(skin.object)
      stage(skin)
      await skin.ready
      if (cancelled) {
        cleanupSkin(skin)
        return
      }
      const readySkin = skin
      let revealed = false
      const show = () => {
        if (cancelled || revealed) return
        finish(readySkin)
        if (readySkin.ownLamps) parent.userData.ownLamps = true
        readySkin.object.visible = true
        revealed = true
        onReveal?.()
        shellStatus.markMounted()
        finishSettle(true)
      }
      if (!publish) {
        show()
      } else {
        const ran = await publish(show)
        if (cancelled) return
        if (!ran && !revealed) {
          scheduleRetry(new Error('Held vehicle shell mount failed'), readySkin)
        }
      }
    } catch (error) {
      scheduleRetry(error, skin)
    }
  }

  void attempt()

  return {
    ready,
    cancel() {
      if (cancelled) return
      cancelled = true
      retryTimer.cancel()
      shellStatus.dispose()
      finishSettle(false)
    },
  }
}
