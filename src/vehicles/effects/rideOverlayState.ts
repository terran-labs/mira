import * as T from 'three/webgpu'
import { float, length, mix, smoothstep } from 'three/tsl'

/** Frame-relative radii keep the sightline open across the middle third in either orientation. */
export function rideOpacity(at: T.Node<'vec2'>, solid: T.Node<'float'>, centre: T.Node<'float'>, edge: T.Node<'float'>) {
  const radius = length(at.sub(0.5).mul(2))
  const clear = mix(centre, edge, smoothstep(0.33, 1, radius))
  return solid.mul(float(1).sub(clear))
}

/**
 * Dedicated Three.js render layer for the local vehicle's opaque outer hull during active
 * Ride-view fade (0 < camera.rideVehicleVisibility < 100, #653). Meshes moved onto this layer
 * are omitted from the main world pass and rendered opaque with their native PBR materials
 * into a lightweight isolated target, then composited once with a screen-space outer contour.
 */
export const RIDE_HULL_LAYER = 12

export interface RideOverlayState {
  /** True only while Ride fade is active and at least one opaque hull mesh sits on RIDE_HULL_LAYER. */
  active: boolean
  /** Isolated single-layer hull opacity (0..1) before screen-space radial vignette. */
  solid: number
  /** Screen-space outer silhouette contour strength (0..1). */
  contour: number
  /** Radial vignette transparency at frame centre (0..1), already ramped smoothly from 100%. */
  centreClear: number
  /** Radial vignette transparency at frame edge (0..1), already ramped smoothly from 100%. */
  edgeClear: number
  /** Contour colour in linear/sRGB perceptual space (scaled by invExposure in PostChain). */
  readonly contourColor: T.Color
}

/** Shared live state updated by RideVehicleLook and read by PostChain / fallback overlay pass. */
export const rideOverlayState: RideOverlayState = {
  active: false,
  solid: 1,
  contour: 0,
  centreClear: 0,
  edgeClear: 0,
  contourColor: new T.Color(0xffffff),
}

export function resetRideOverlayState(): void {
  rideOverlayState.active = false
  rideOverlayState.solid = 1
  rideOverlayState.contour = 0
  rideOverlayState.centreClear = 0
  rideOverlayState.edgeClear = 0
}
