import { create } from "react-test-renderer";
import { expect, it } from "vitest";
import NxBackdrop from "./NxBackdrop";
import { nxBackdropPhase, NX_BACKDROP_PHASES } from "./backdropPhases";

it("renders the nebula layers as one decorative root hidden from assistive tech", () => {
  const root = create(<NxBackdrop phase="thinking" />).toJSON();
  expect(root.props["aria-hidden"]).toBe("true");
  expect(root.props.className).toContain("nx2-bd");
  expect(root.props.className).toContain("nx2-bd-ph-thinking");
  const layers = root.children.map((c) => c.props.className);
  expect(layers).toEqual(["nx2-bd-base", "nx2-bd-stars", "nx2-bd-arc", "nx2-bd-vignette"]);
});

it("maps every listening state to a known phase and anything else to idle", () => {
  expect(NX_BACKDROP_PHASES).toEqual(["idle", "listening", "thinking", "speaking", "working"]);
  expect(nxBackdropPhase("speaking")).toBe("speaking");
  expect(nxBackdropPhase("bogus")).toBe("idle");
  expect(nxBackdropPhase(undefined)).toBe("idle");
});
