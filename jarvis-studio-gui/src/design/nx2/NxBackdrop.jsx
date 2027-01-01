/* NxBackdrop — the "Nebula" background from the approved NEX design: a static space gradient,
   a few stars and one shallow glowing arc whose tilt follows the assistant phase. It is one
   decorative layer with no state of its own, so it costs almost nothing to render. Colours and
   geometry come from nx2.css, scoped to .nx2-bd so the rest of the app keeps its own theme. */
import "./nx2.css";
import { nxBackdropPhase } from "./backdropPhases";

export default function NxBackdrop({ phase = "idle" }) {
  return (
    <div className={`nx2-bd nx2-bd-ph-${nxBackdropPhase(phase)}`} aria-hidden="true">
      <div className="nx2-bd-base" />
      <div className="nx2-bd-stars" />
      <div className="nx2-bd-arc" />
      <div className="nx2-bd-vignette" />
    </div>
  );
}
