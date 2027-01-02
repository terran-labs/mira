/**
 * Paints the conifer atlas off the main thread (issue 762): the 2048 desktop atlas takes
 * about a second, and a stalled main thread is where freezes hide.
 */
import { alderAtlasLevels, coniferAtlasLevels } from './coniferAtlasPaint'

self.onmessage = (event: MessageEvent<{ res: number; alderOnly?: boolean }>) => {
  const levels = event.data.alderOnly ? alderAtlasLevels() : coniferAtlasLevels(event.data.res)
  ;(self as unknown as Worker).postMessage({ res: event.data.res, levels }, levels.map(l => l.data.buffer))
}
