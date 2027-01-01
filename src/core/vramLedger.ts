import type { BufferGeometry, RenderTarget, StorageBufferAttribute, Texture } from 'three/webgpu'

type Resource = Texture | RenderTarget | BufferGeometry | StorageBufferAttribute
export interface VramEntry {
  readonly kind: 'Texture' | 'RenderTarget' | 'BufferGeometry' | 'StorageBufferAttribute'
  readonly label: string
  readonly bytes: number
}

/**
 * Opt in at the probe site with createVramLedger(enabled) and ledger?.track(...).
 * Disabled probes skip even the byte calculation. Count a target with its attachments
 * once. Bytes describe the caller's allocation, not GPU driver overhead.
 */
export function createVramLedger(enabled: boolean) {
  if (!enabled) return undefined

  // Keep the receipt even when a resource is garbage collected without disposal.
  // Never keep the resource itself alive for the sake of a measurement.
  const tracked = new WeakSet<Resource>()
  const live = new Map<number, VramEntry>()
  let next = 0

  function track(resource: Resource, label: string, bytes: number): void {
    if (tracked.has(resource)) return
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new RangeError('Expected a nonnegative byte count')
    const kind = 'isRenderTarget' in resource ? 'RenderTarget'
      : 'isBufferGeometry' in resource ? 'BufferGeometry'
      : 'isStorageBufferAttribute' in resource ? 'StorageBufferAttribute' : 'Texture'
    const id = next++
    tracked.add(resource)
    live.set(id, Object.freeze({ kind, label, bytes }))
    function release() {
      resource.removeEventListener('dispose', release)
      tracked.delete(resource)
      live.delete(id)
    }
    resource.addEventListener('dispose', release)
  }

  return {
    track,
    beginScope: () => next,
    // A resize can retire an older allocation and replace it with one of the
    // same size. Subtracting live byte totals would hide the replacement.
    endScope(start: number) {
      const entries: VramEntry[] = []
      for (const [id, entry] of live) if (id >= start) entries.push(entry)
      return {
        leakedEntries: () => entries.slice(),
        leakedBytes: () => entries.reduce((total, entry) => total + entry.bytes, 0),
      }
    },
  }
}
