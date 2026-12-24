/**
 * The pixel ratio for a full-size screenshot (Game.snapshot): the device's own, never below
 * what play already uses, and with the picture's long side no more than `maxSide` pixels, so a
 * phone is not asked for a frame larger than its memory allows.
 */
export function snapshotPixelRatio(current: number, device: number, longSideCss: number, maxSide: number): number {
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 1
  const safeDevice = Number.isFinite(device) && device > 0 ? device : safeCurrent
  const hasBounds = Number.isFinite(longSideCss) && longSideCss > 0 && Number.isFinite(maxSide) && maxSide > 0
  const cap = hasBounds ? maxSide / longSideCss : safeDevice
  return Math.max(safeCurrent, Math.min(safeDevice, cap))
}
