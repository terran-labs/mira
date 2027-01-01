import { MathUtils } from 'three/webgpu'

/**
 * Work in the camera's right/forward plane. Rotate the measured velocity
 * towards the stick before changing its length. A reversal can then travel
 * through a planted turn without two opposing forces killing the stride.
 */
export class FootSteering {
  forward = 0
  across = 0
  private turnSide = 1

  steer(dt: number, turnLimit: number, forward: number, across: number, strafe: number,
    speedFwd: number, speedRight: number, facingFwd: number, facingRight: number, grounded: boolean) {
    const { clamp } = MathUtils
    const right = clamp(across + strafe, -1, 1)
    const length = Math.hypot(forward, right)
    const scale = Math.max(1, length)
    this.forward = forward / scale
    this.across = right / scale
    if (length < .05) return 0

    const limit = turnLimit * 2.75
    // The shoulders face along WASD. Q and E add travel without yawing
    // sideways, even while the player feathers a diagonal.
    const aim = Math.hypot(forward, across) > .05 ? forward : 1
    const cross = facingFwd * across - facingRight * aim
    const dot = facingFwd * aim + facingRight * across
    if (Math.abs(cross) > .05) this.turnSide = Math.sign(cross)
    const error = dot < 0 && Math.abs(cross) < .005 ? this.turnSide * Math.PI : Math.atan2(cross, dot)
    const speed = Math.hypot(speedFwd, speedRight)
    if (grounded && speed > .35 && Math.abs(strafe) < .05) {
      const bend = speedFwd * right - speedRight * forward
      const along = speedFwd * forward + speedRight * right
      const angle = along < 0 && Math.abs(bend) < .005 ? this.turnSide * Math.PI : Math.atan2(bend, along)
      // Lead the hips by a fraction of a step. The velocity controller
      // applies only a fraction of this target on each simulation tick.
      const arc = limit * (dt + 1 / (speed > 4 ? 9.5 : 24))
      if (Math.abs(angle) > arc) {
        const turn = Math.sign(angle) * arc
        const gain = Math.min(1, length) / speed
        this.forward = (speedFwd * Math.cos(turn) - speedRight * Math.sin(turn)) * gain
        this.across = (speedRight * Math.cos(turn) + speedFwd * Math.sin(turn)) * gain
      }
    }
    return -limit * Math.tanh(9 * error / limit)
  }
}
