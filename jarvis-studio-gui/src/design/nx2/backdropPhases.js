/* Assistant phases the Nebula backdrop knows. Kept apart from the component so that the
   component file exports only components (react-refresh rule). */
export const NX_BACKDROP_PHASES = ["idle", "listening", "thinking", "speaking", "working"];

export function nxBackdropPhase(phase) {
  return NX_BACKDROP_PHASES.includes(phase) ? phase : "idle";
}
