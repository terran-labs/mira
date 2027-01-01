import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { encodeShot } from '../../src/ui/screenshot'

const png = (id: number) => new Blob([String(id)], { type: 'image/png' })
const fallback = png(0)
function frame(id = 1) {
  return {
    width: id, height: 2,
    toBlob: vi.fn((done: BlobCallback) => done(fallback)),
  } as unknown as HTMLCanvasElement
}

const closed = vi.fn()
const terminate = vi.fn()
class Encoder {
  onmessage!: (event: { data: Blob | null }) => void
  onerror!: (event: Event) => void
  terminate = terminate
  postMessage(bitmap: ImageBitmap, transfer: Transferable[]) {
    expect(transfer).toEqual([bitmap])
    queueMicrotask(() => this.onmessage({ data: png(bitmap.width) }))
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', Encoder)
  vi.stubGlobal('OffscreenCanvas', class { convertToBlob() {} })
  vi.stubGlobal('createImageBitmap', async ({ width }: HTMLCanvasElement) => ({ width, close: closed }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('delivers ten overlapping shots in order and releases each worker and bitmap', async () => {
  const frames = Array.from({ length: 10 }, (_, i) => frame(i + 1))
  const delivered: Blob[] = []
  await Promise.all(frames.map(copy => encodeShot(copy).then(blob => delivered.push(blob!))))
  expect(await Promise.all(delivered.map(blob => blob.text()))).toEqual(frames.map(copy => String(copy.width)))
  for (const copy of frames) expect(copy.toBlob).not.toHaveBeenCalled()
  expect(closed).toHaveBeenCalledTimes(10)
  expect(terminate).toHaveBeenCalledTimes(10)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['Worker', 'OffscreenCanvas', 'convertToBlob', 'createImageBitmap'])('uses the canvas without %s', async name => {
  if (name === 'convertToBlob') vi.stubGlobal('OffscreenCanvas', class {})
  else vi.stubGlobal(name, undefined)
  const copy = frame()
  expect(await encodeShot(copy)).toBe(fallback)
  expect(copy.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
})

it('uses the canvas if worker construction or bitmap creation fails', async () => {
  vi.stubGlobal('Worker', class { constructor() { throw new Error('blocked') } })
  expect(await encodeShot(frame())).toBe(fallback)
  vi.stubGlobal('Worker', Encoder)
  vi.stubGlobal('createImageBitmap', async () => { throw new Error('copy failed') })
  expect(await encodeShot(frame())).toBe(fallback)
  expect(terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers from transfer, worker and encoding errors without losing the following shot', async () => {
  vi.spyOn(Encoder.prototype, 'postMessage')
    .mockImplementationOnce(() => { throw new Error('transfer failed') })
    .mockImplementationOnce(function (this: Encoder) { this.onerror(new Event('error')) })
    .mockImplementationOnce(function (this: Encoder) { this.onmessage({ data: null }) })
  const shots = await Promise.all([1, 2, 3, 4].map(id => encodeShot(frame(id))))
  for (const failed of shots.slice(0, 3)) expect(failed).toBe(fallback)
  expect(await shots[3]?.text()).toBe('4')
  expect(closed).toHaveBeenCalledTimes(4)
  expect(terminate).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
})

it('times out a silent worker and closes a bitmap that arrives after fallback', async () => {
  const post = vi.spyOn(Encoder.prototype, 'postMessage').mockImplementation(() => {})
  const silent = encodeShot(frame())
  await vi.runAllTimersAsync()
  expect(await silent).toBe(fallback)
  let finish!: (bitmap: { close: () => void }) => void
  vi.stubGlobal('createImageBitmap', () => new Promise(resolve => { finish = resolve }))
  const late = encodeShot(frame())
  await vi.runAllTimersAsync()
  expect(await late).toBe(fallback)
  finish({ close: closed })
  await Promise.resolve()
  expect(post).toHaveBeenCalledOnce()
  expect(closed).toHaveBeenCalledTimes(2)
  expect(terminate).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('the worker closes its received bitmap even if drawing fails', async () => {
  const scope = { postMessage: vi.fn(), onmessage: vi.fn() }
  const drawImage = vi.fn().mockImplementationOnce(() => { throw new Error('draw failed') })
  const result = png(7)
  vi.stubGlobal('self', scope)
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { drawImage } }
    async convertToBlob() { return result }
  })
  await import('../../src/ui/screenshotEncodeWorker')
  for (let i = 0; i < 2; i++) {
    const bitmap = { width: 10, height: 20, close: vi.fn() }
    await scope.onmessage({ data: bitmap })
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0)
    expect(bitmap.close).toHaveBeenCalledOnce()
  }
  expect(scope.postMessage.mock.calls).toEqual([[null], [result]])
})
