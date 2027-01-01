import * as T from 'three/webgpu'
import { float, length, mix, smoothstep } from 'three/tsl'

/**
 * Default inner frame-relative radius (0 = centre, 1 = mid-edge, sqrt(2) = corner) for the
 * Ride-view central dissolve vignette (#653, #1689: doubled from 0.33 to 0.66 so more of the
 * foreground vehicle clears near camera centre while outer fenders/wheels still frame the view).
 */
export const RIDE_VIGNETTE_INNER_DEFAULT = 0.66
/** Smooth feathering band width in frame-relative radius units (keeps edge transition soft). */
export const RIDE_VIGNETTE_FEATHER = 0.66
/** Default outer frame-relative radius where the vignette reaches edgeClear. */
export const RIDE_VIGNETTE_OUTER_DEFAULT = RIDE_VIGNETTE_INNER_DEFAULT + RIDE_VIGNETTE_FEATHER

/** CPU mirror of `rideOpacity` for testing radial falloff and feathering continuity. */
export function rideVignetteOpacity(
  radius: number,
  solid: number,
  centre: number,
  edge: number,
  inner = RIDE_VIGNETTE_INNER_DEFAULT,
): number {
  const outer = inner + RIDE_VIGNETTE_FEATHER
  const t = Math.max(0, Math.min(1, (radius - inner) / (outer - inner)))
  const s = t * t * (3 - 2 * t)
  const clear = centre + (edge - centre) * s
  return solid * (1 - clear)
}

/** Frame-relative radii keep a wide central sightline open in either orientation (#653, #1689). */
export function rideOpacity(
  at: T.Node<'vec2'>,
  solid: T.Node<'float'>,
  centre: T.Node<'float'>,
  edge: T.Node<'float'>,
  inner: T.Node<'float'> = float(RIDE_VIGNETTE_INNER_DEFAULT),
) {
  const radius = length(at.sub(0.5).mul(2))
  const clear = mix(centre, edge, smoothstep(inner, inner.add(RIDE_VIGNETTE_FEATHER), radius))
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
  /** Radial vignette inner full-clear radius in frame-relative units (0..1, default 0.66). */
  vignetteInner: number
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
  vignetteInner: RIDE_VIGNETTE_INNER_DEFAULT,
  contourColor: new T.Color(0xffffff),
}

export function resetRideOverlayState(): void {
  rideOverlayState.active = false
  rideOverlayState.solid = 1
  rideOverlayState.contour = 0
  rideOverlayState.centreClear = 0
  rideOverlayState.edgeClear = 0
  rideOverlayState.vignetteInner = RIDE_VIGNETTE_INNER_DEFAULT
}
