/* NxOrb — the NEX design orb. It keeps the props of the app's Orb (status, paused, onClick,
   label), so it can take its place without changing any caller. The state shown is the real
   assistant status passed in; nothing here keeps its own state. Each state is one layer that
   cross-fades in; hidden layers and everything under a covered screen pause their animation.
   Decorative orbs (the large one on Home) are not focusable and do not talk, so there is one
   talk control on the screen. */
import "./nx2.css";
import { nxBackdropPhase } from "./backdropPhases";
import idleImg from "./assets/orb-idle.webp";
import thinkImg from "./assets/orb-thinking.webp";
import speakImg from "./assets/orb-speaking.webp";

// Bar heights follow the reference waveform: symmetric, tallest in the middle.
const BARS = [0.1, 0.16, 0.22, 0.32, 0.26, 0.44, 0.54, 0.46, 0.68, 0.8, 0.64, 0.9, 1, 0.88, 0.66, 0.8, 0.6, 0.48, 0.56, 0.42, 0.3, 0.34, 0.22, 0.16, 0.1];

export default function NxOrb({ status = "idle", paused = false, onClick, label, decorative = false, hero = false }) {
  const phase = nxBackdropPhase(status);
  const on = (p) => (phase === p ? " on" : "");
  const cls = `nx2-orb nx2-orb-${phase}${paused ? " is-paused" : ""}${hero ? " nx2-orb--hero" : ""}`;
  const body = (
    <>
      <span className="nx2-o-halo" aria-hidden="true" />
      <span className={`nx2-o-layer nx2-o-idle${on("idle")}`} aria-hidden="true">
        <span className="nx2-o-breathe">
          <img src={idleImg} alt="" className="nx2-o-idle-img" draggable={false} />
          <span className="nx2-o-shimmer" />
        </span>
      </span>
      <span className={`nx2-o-layer nx2-o-listen${on("listening")}`} aria-hidden="true">
        <span className="nx2-o-ring nx2-o-ring-a" />
        <span className="nx2-o-ring nx2-o-ring-b" />
        <span className="nx2-o-ripple" />
        <span className="nx2-o-ripple nx2-o-ripple-2" />
        <span className="nx2-o-bars">
          {BARS.map((h, i) => (
            <i
              key={i}
              style={{
                "--h": h,
                "--d": `${0.85 + ((i * 37) % 7) / 10}s`,
                "--dl": `${-((i * 53) % 11) / 10}s`,
                "--lo": 0.28 + ((i * 17) % 5) / 20,
              }}
            />
          ))}
        </span>
      </span>
      <span className={`nx2-o-layer nx2-o-think${on("thinking")}`} aria-hidden="true">
        <span className="nx2-o-think-glow" />
        <img src={thinkImg} alt="" className="nx2-o-think-b" draggable={false} />
        <img src={thinkImg} alt="" className="nx2-o-think-a" draggable={false} />
        <span className="nx2-o-orbit"><span /></span>
        <span className="nx2-o-orbit nx2-o-orbit-2"><span /></span>
      </span>
      <span className={`nx2-o-layer nx2-o-speak${on("speaking")}`} aria-hidden="true">
        <span className="nx2-o-band">
          <span className="nx2-o-amp nx2-o-amp-b"><img src={speakImg} alt="" className="nx2-o-flow-b" draggable={false} /></span>
          <span className="nx2-o-amp nx2-o-amp-a"><img src={speakImg} alt="" className="nx2-o-flow-a" draggable={false} /></span>
        </span>
      </span>
      <span className={`nx2-o-layer nx2-o-work${on("working")}`} aria-hidden="true">
        <span className="nx2-o-work-dash" />
        <span className="nx2-o-work-arc" />
        <span className="nx2-o-work-orbit"><span /></span>
        <img src={idleImg} alt="" className="nx2-o-work-core" draggable={false} />
      </span>
    </>
  );
  if (decorative) {
    return <span className={cls} data-status={phase} aria-hidden="true">{body}</span>;
  }
  return (
    <button type="button" className={cls} data-status={phase} onClick={onClick} aria-label={label}>
      {body}
    </button>
  );
}
