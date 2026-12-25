/**
 * A vehicle half way through an opening is drawn in two places in one frame (#1075,
 * gear/portal/PortalView.ts): it is moved for one draw of the scene and put back for the next.
 *
 * Whatever is worked out once a frame from where a vehicle stands, and kept for the frame's other
 * draws, must ask for `places` beside the frame's number. It changes each time a vehicle is moved
 * or put back within a frame, and never otherwise.
 */
export const movedInFrame = { places: 0 }
