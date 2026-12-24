// Temporary choice for the matched laboratory captures. Keep the released car on ordinary visits.
const take = typeof location !== 'undefined'
  ? new URLSearchParams(location.search).get('study1065') : null

// Dimensions in metres. The foil rolls up from its centre to its tips. A swept leading
// edge leaves the trailing lip over the existing tail lamps and clear of the hitch.
const shapes = {
  // Kestrel: low outer rails, swept blades, a narrow racing flash.
  1: { span: .84, lift: -.032, curl: .055, sweep: .17, flare: .018, stripe: .095,
    mouth: .49, tilt: -.33, lip: 'chrome', motor: .044, shoulder: -.026 },
  // Terrapin: broad shoulders, a thick short spoiler and deep, armoured side inlets.
  2: { span: .72, lift: .086, curl: -.056, sweep: -.055, flare: .083, stripe: .235,
    mouth: .78, tilt: .08, lip: 'accent', motor: 0, shoulder: .075 },
  // Skimmer: a rising, forked wake at the tail with reverse-swept motor vanes.
  3: { span: .89, lift: .024, curl: .168, sweep: .105, flare: .042, stripe: .155,
    mouth: .63, tilt: .38, lip: 'paint', motor: -.046, shoulder: .028 },
}
export const study = take === '1' || take === '2' || take === '3' ? shapes[take] : null

export function foil(x: number, y: number, z: number) {
  if (!study) return [x, y, z]
  const across = Math.min(1, Math.abs(x) / .69)
  // Keep the fine leading edge on a straight chord through the centre panel.
  // A quadratic here can turn its long, narrow seam triangles inside out.
  const tip = across * Math.max(.64, across)
  const leading = Math.max(0, (2.055 - z) / .53)
  return [x * study.span / .69, y + study.lift + study.curl * tip,
    z + study.sweep * tip * leading]
}
