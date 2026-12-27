import { readVehicleChoice } from '../../ui/VehicleChoice'
import { GeckoDriver } from '../../vehicles/drivers/GeckoDriver'
import { OMEGA_SEAT, OMEGA_WHEEL } from '../../vehicles/omega/omegaBody'
import { waitForLabRelease } from './lifetime'
import { npcStudyFromQuery } from './routes'
import { Stage } from './stage'

export async function mountNpcs(panel: HTMLElement, query: URLSearchParams, signal: AbortSignal) {
  const study = npcStudyFromQuery(query)
  const url = new URL(location.href)
  url.searchParams.set('section', 'npcs')
  url.searchParams.set('item', study.id)
  url.searchParams.delete('tab')
  if (url.href !== location.href) history.replaceState(history.state, '', url.href)

  panel.innerHTML = `
    <header class="toolbar">
      <h2 id="npc-title"></h2>
      <div class="npc-controls">
        <label>Steering
          <input name="steering" type="range" min="-1" max="1" step="0.05" value="0">
        </label>
        <label>Acceleration
          <input name="acceleration" type="range" min="-1" max="1" step="0.05" value="0">
        </label>
        <div class="npc-actions">
          <button type="button" data-bump>Bump</button>
          <button type="button" data-reset>Reset pose</button>
        </div>
      </div>
    </header>
    <div class="npc-stage"></div>
    <p class="npc-status" role="status">Loading pilot…</p>
  `
  panel.querySelector('#npc-title')!.textContent = study.label
  const steering = panel.querySelector<HTMLInputElement>('[name="steering"]')!
  const acceleration = panel.querySelector<HTMLInputElement>('[name="acceleration"]')!
  let bumpRemaining = 0
  panel.querySelector('[data-bump]')!.addEventListener('click', () => {
    // A brief pulse drives the same spring used by the driver in the Omega.
    bumpRemaining = 0.1
  }, { signal })
  panel.querySelector('[data-reset]')!.addEventListener('click', () => {
    steering.value = acceleration.value = '0'
    bumpRemaining = 0
  }, { signal })
  const status = panel.querySelector<HTMLElement>('.npc-status')!
  try {
    const stage = new Stage(panel.querySelector<HTMLElement>('.npc-stage')!, signal)
    signal.addEventListener('abort', () => waitForLabRelease(signal, stage.dispose()), { once: true })
    await stage.show({
      ...study,
      category: 'NPCs',
      build: () => {
        const [sx, sy, sz] = OMEGA_SEAT
        const [wx, wy, wz] = OMEGA_WHEEL
        const pilot = new GeckoDriver({ skin: readVehicleChoice().skinColor, wheel: [wx - sx, wy - sy, wz - sz] })
        pilot.object.rotation.y = Math.PI // Face the studio's opening camera.
        return {
          object: pilot.object,
          update: dt => {
            const steer = Number.isFinite(steering.valueAsNumber) ? steering.valueAsNumber : 0
            const accel = Number.isFinite(acceleration.valueAsNumber) ? acceleration.valueAsNumber : 0
            pilot.update(steer, accel, dt, bumpRemaining > 0 ? 1 : 0)
            bumpRemaining = Math.max(0, bumpRemaining - dt)
          },
          dispose: () => pilot.dispose(),
        }
      },
    }, [{ look: 0, label: 'Seated driving pose' }])
    status.hidden = true
  } catch (error) {
    if (signal.aborted) return
    status.textContent = 'The Omega pilot could not open.'
    console.error(error)
  }
}
