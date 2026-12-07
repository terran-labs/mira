import { HANDLES, clampShape, defaultShape, type Shape } from './handles'

/**
 * Share codes: one URL-safe base64 character for the version, then one per handle holding its
 * step count from the handle's minimum. Every handle has at most 63 steps, so 15 handles make
 * a 16 character code. A new handle or a changed range needs a new version.
 */
export const CODE_VERSION = 1
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64_DEC = new Int8Array(128).fill(-1)
for (let i = 0; i < B64.length; i++) B64_DEC[B64.charCodeAt(i)] = i

export function encodeShape(s: Shape): string {
  let out = B64[CODE_VERSION]
  for (let i = 0; i < HANDLES.length; i++) {
    const h = HANDLES[i]
    const v = s[h.id]
    const clamped = v <= h.min ? h.min : v >= h.max ? h.max : v
    out += B64[Math.round((clamped - h.min) / h.step)]
  }
  return out
}

/** Back to a shape; anything unreadable or of another version is the default shape. */
export function decodeShape(code: string): Shape {
  const count = HANDLES.length
  if (code.length !== count + 1) return defaultShape()
  const c0 = code.charCodeAt(0)
  if (c0 >= 128 || B64_DEC[c0] !== CODE_VERSION) return defaultShape()
  const s: Partial<Shape> = {}
  for (let i = 0; i < count; i++) {
    const cc = code.charCodeAt(i + 1)
    const val = cc < 128 ? B64_DEC[cc] : -1
    if (val < 0) return defaultShape()
    const h = HANDLES[i]
    s[h.id] = h.min + val * h.step
  }
  return clampShape(s)
}
