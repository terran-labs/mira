import { params } from '../../../shared/params'
import { muted } from '../../audio/params'
import { beginPortSound, clearPortSound } from './portSound'

/** Start during covered construction. Never hold up the reveal or open an
 * audio context here. A muted player only needs samples after unmuting. */
export function prepareSound() {
  const state = beginPortSound()
  let worker: Worker | undefined
  let unsubscribe: (() => void) | undefined
  function stop() {
    worker?.terminate()
    worker = undefined
  }
  function start() {
    if (typeof Worker === 'undefined') return
    try {
      worker = new Worker(new URL('./rumbleWorker.ts', import.meta.url), { type: 'module' })
    } catch { return }
    worker.onmessage = (event: MessageEvent<Float32Array>) => {
      if (state.present) state.samples = event.data
      stop()
    }
    worker.onerror = stop
  }
  if (muted.value) {
    unsubscribe = params.onChange(id => {
      if (id === muted.def.id && !muted.value) {
        unsubscribe?.()
        unsubscribe = undefined
        start()
      }
    })
  } else start()
  return {
    state,
    dispose() {
      unsubscribe?.()
      stop()
      clearPortSound(state)
    },
  }
}
