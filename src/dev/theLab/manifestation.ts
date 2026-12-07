import './manifestation.css'

/** A short-lived layer of light assembled over the specimen's first real frame.
 * Strands curve inward from different depths, gather at its silhouette, then
 * evaporate. It needs no render target or second canvas. */
export function manifestSpecimen(stage: HTMLElement) {
  stage.querySelector(':scope > .specimen-light')?.remove()
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const layer = document.createElement('div')
  layer.className = 'specimen-light'
  layer.setAttribute('aria-hidden', 'true')
  const paths: string[] = []
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6
    const x = Math.cos(angle), y = Math.sin(angle)
    const point = (radius: number, twist: number) =>
      (200 + x * radius - y * twist).toFixed(1) + ' ' + (150 + y * radius * .72 + x * twist).toFixed(1)
    const curve = 'M' + point(295,0) + ' C' + point(192,63) + ',' + point(116,-34) + ',' + point(15,4)
    paths.push('<path pathLength="1" d="' + curve + '" style="--delay:' + (i % 4 * 35) + 'ms"/>')
  }
  layer.innerHTML = '<svg viewBox="0 0 400 300" preserveAspectRatio="none"><g>' + paths.join('') + '</g></svg>'
  stage.append(layer)
  layer.addEventListener('animationend', event => {
    if (event.target === layer) layer.remove()
  })
}
