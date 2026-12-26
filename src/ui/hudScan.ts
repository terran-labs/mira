import './hud-scan.css'

const duration = 280

/** Follow the painted glass and the same shedding switches as glass.css. */
export function hudScanAllowed(root: DOMStringMap, shell: DOMStringMap, reduced: boolean): boolean {
  return !reduced && root.glassMaterial === 'holodeck' && root.gfx !== '0' && root.gfx !== '1'
    && root.driveGlass !== 'shed' && shell.uiFrost !== 'off'
}

/** Sweep the two sides towards their own screen edges. Only the clips and light move.
 * The rail owns the clock so a second lock can reverse all the layers together. */
export function scanHud(shell: HTMLElement, rail: HTMLElement, show: boolean) {
  const layers: Animation[] = []
  shell.dataset.hudScan = show ? 'in' : 'out'
  const timing: KeyframeAnimationOptions = {
    duration, easing: 'cubic-bezier(.35, .05, .65, .95)', fill: 'both', direction: show ? 'reverse' : 'normal',
  }
  function wipe(el: HTMLElement, left: boolean) {
    const edge = 'calc(100% + 24px)'
    const end = left ? `inset(-24px ${edge} -24px -24px)` : `inset(-24px -24px -24px ${edge})`
    const motion = el.animate({
      clipPath: ['inset(-24px -24px -24px -24px)', end], opacity: [1, 1], visibility: ['visible', 'visible'],
    }, timing)
    layers.push(motion)
    return motion
  }
  function light(el: HTMLElement, left: boolean) {
    const transform = left
      ? ['translateX(24px) scaleX(-1)', 'translateX(calc(-100% - 24px)) scaleX(-1)']
      : ['translateX(-24px)', 'translateX(calc(100% + 24px))']
    layers.push(el.animate({ transform, opacity: [0, 1, 1, 1, 1, 1, 0] }, { ...timing, pseudoElement: '::after' }))
  }
  const motion = wipe(rail, false)
  for (const row of rail.querySelectorAll<HTMLElement>('.rail-command, .wi-cards > .wi-card:not([hidden])')) light(row, false)
  // The drum, the held gear and live gauges remain readable while driving.
  for (const row of shell.querySelectorAll<HTMLElement>('.hud-accessories .acc-row:not(.has-gauge), .hud-chat, .gs-detail > :not(.gs-held)')) {
    if (row.hidden) continue
    wipe(row, true)
    light(row, true)
  }
  return {
    motion,
    reverse(visible: boolean) {
      shell.dataset.hudScan = visible ? 'in' : 'out'
      for (const layer of layers) layer.reverse()
    },
    cancel() {
      for (const layer of layers) layer.cancel()
      delete shell.dataset.hudScan
    },
  }
}
