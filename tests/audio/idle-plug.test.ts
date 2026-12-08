// IdlePlug (src/audio/Engine.ts) unplugs a silent sub-voice so the audio thread skips it. Bug it
// catches: a chain cut while its fade can still be heard, or left unplugged when it should sound.
import { describe, expect, it, vi } from 'vitest'
import { IdlePlug, TimedPlug } from '../../src/audio/Engine'

const nodes = () => {
  const to = {} as AudioNode
  const from = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode & { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }
  return { from, to, plug: new IdlePlug(from, to, 1) }
}

describe('IdlePlug', () => {
  it('starts unplugged and stays so before any level is asked for', () => {
    const { from, plug } = nodes()
    plug.step(NaN, 0); plug.step(0, 5)
    expect(plug.connected).toBe(false)
    expect(from.connect).not.toHaveBeenCalled()
  })

  it('plugs in the same step its gain is aimed above silence', () => {
    const { from, to, plug } = nodes()
    plug.step(0.2, 0)
    expect(plug.connected).toBe(true)
    expect(from.connect).toHaveBeenCalledWith(to)
    plug.step(0.3, 0.1)
    expect(from.connect).toHaveBeenCalledOnce()
  })

  it('unplugs only after the gain has been aimed at zero for the settle time', () => {
    const { from, to, plug } = nodes()
    plug.step(0.2, 0)
    plug.step(0, 1); plug.step(0, 1.5); plug.step(0, 1.99)
    expect(plug.connected).toBe(true)
    plug.step(0, 2)
    expect(plug.connected).toBe(false)
    expect(from.disconnect).toHaveBeenCalledWith(to)
  })

  it('restarts the settle time when the level comes back during the fade', () => {
    const { plug } = nodes()
    plug.step(0.2, 0); plug.step(0, 1); plug.step(0.1, 1.5); plug.step(0, 2)
    plug.step(0, 2.9)
    expect(plug.connected).toBe(true)
    plug.step(0, 3)
    expect(plug.connected).toBe(false)
  })
})

describe('TimedPlug', () => {
  it('connects on wake, extends on overlapping notes, and disconnects past its deadline', () => {
    const to = {} as AudioNode
    const from = { connect: vi.fn(), disconnect: vi.fn() } as unknown as AudioNode & { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }
    const plug = new TimedPlug(from, to)
    expect(plug.connected).toBe(false)
    plug.wake(2)
    expect(plug.connected).toBe(true)
    expect(from.connect).toHaveBeenCalledOnce()
    plug.wake(1.5) // shorter deadline never shortens an active tail
    plug.step(1.8)
    expect(plug.connected).toBe(true)
    plug.wake(3.5)
    plug.step(2.5)
    expect(plug.connected).toBe(true)
    plug.step(3.6)
    expect(plug.connected).toBe(false)
    expect(from.disconnect).toHaveBeenCalledWith(to)
  })
})
