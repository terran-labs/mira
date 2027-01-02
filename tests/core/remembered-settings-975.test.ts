/**
 * Personal settings survive a reload (#975).
 *
 * The bug this catches: a player pulls the volume down, sets a field of view, a touch speed or
 * "Bots may play with me", reloads, and finds it back at its default. Values are taken from each
 * setting's own definition, so retuning a default never breaks this.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const memory = () => {
  const items = new Map<string, string>()
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v) }, removeItem: (k: string) => { items.delete(k) }, items }
}
type Module = Record<string, unknown>
const groups: Record<string, { load: () => Promise<Module>; ids: string[] }> = {
  'mute music and volumes': { load: () => import('../../src/audio/params'), ids: ['audio.musicMuted', 'audio.master', 'audio.music', 'audio.voice', 'audio.voiceDuck', 'audio.voiceWorld', 'audio.wildlife'] },
  camera: { load: () => import('../../src/core/ChaseCamera'), ids: ['camera.fov', 'camera.distance', 'camera.autoFollow', 'camera.sensitivity', 'camera.pitchDamping', 'camera.rideCentreClear', 'camera.rideEdgeClear', 'camera.rideVignetteSize'] },
  touch: { load: () => import('../../src/ui/TouchPreferences'), ids: ['touch.cameraGestures', 'touch.pinchSpeed', 'touch.aimSpeed', 'touch.aimRadius', 'touch.aimCurve'] },
  'bots may play with me': { load: () => import('../../src/bots/play/PlayDirector'), ids: ['bots.playWithMe'] },
}

/** A page load: every module fresh, the store as the last visit left it. */
async function visit(load: () => Promise<Module>) {
  vi.resetModules()
  await load()
  return (await import('../../shared/params')).params
}
const moved = (def: { default: unknown; min?: number; max?: number }) =>
  typeof def.default === 'boolean' ? !def.default : def.default === def.min ? def.max! : def.min!

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('personal settings are kept across a reload (#975)', () => {
  for (const [name, { load, ids }] of Object.entries(groups)) {
    it(`${name}: a changed setting comes back, and one put back to its default leaves nothing stored`, async () => {
      const store = memory()
      vi.stubGlobal('localStorage', store)
      let params = await visit(load)
      const chosen = new Map(ids.map(id => [id, moved(params.get(id)!.def)]))
      for (const [id, value] of chosen) params.set(id, value)

      params = await visit(load)
      for (const [id, value] of chosen) expect(params.get(id)!.value, id).toBe(value)

      for (const id of ids) params.set(id, params.get(id)!.def.default)
      expect([...store.items.keys()]).toEqual([])
      params = await visit(load)
      for (const id of ids) expect(params.get(id)!.value, id).toBe(params.get(id)!.def.default)
    }, 60_000)
  }

  it('an untouched setting follows a changed default, and a changed one does not', async () => {
    vi.stubGlobal('localStorage', memory())
    const define = async (value: number) => {
      vi.resetModules()
      const { defineParam, params } = await import('../../shared/params')
      const { rememberSettings } = await import('../../src/core/rememberedSettings')
      const make = (id: string) => defineParam<number>({ id, label: id, group: 'Test', scope: 'client', default: value, min: 0, max: 10 })
      const pair = { touched: make('test.touched'), untouched: make('test.untouched') }
      rememberSettings([pair.touched, pair.untouched])
      return { ...pair, params }
    }
    const first = await define(2)
    first.params.set('test.touched', 7)
    const second = await define(5)
    expect(second.untouched.value).toBe(5)
    expect(second.touched.value).toBe(7)
  })

  it('stores only what the player changed, never a preset or the room', async () => {
    const store = memory()
    vi.stubGlobal('localStorage', store)
    const params = await visit(groups.touch.load)
    params.set('touch.pinchSpeed', 9, 'preset')
    params.set('touch.aimSpeed', 900, 'remote')
    expect([...store.items.keys()]).toEqual([])
  })

  it('blocked storage leaves a setting working for the visit', async () => {
    const blocked = () => { throw new Error('blocked') }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    const params = await visit(groups.touch.load)
    params.set('touch.pinchSpeed', 9)
    expect(params.get('touch.pinchSpeed')!.value).toBe(9)
  })
})
