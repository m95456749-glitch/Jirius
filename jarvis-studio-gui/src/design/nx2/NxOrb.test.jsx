import { create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import NxOrb from "./NxOrb";

const layerOn = (view) =>
  view
    .root.findAll((n) => typeof n.type === "string" && n.props.className && n.props.className.includes("nx2-o-layer") && n.props.className.includes(" on"))
    .map((n) => n.props.className.split(" ").find((c) => c.startsWith("nx2-o-") && c !== "nx2-o-layer"));

it("shows exactly the layer of the real assistant status, for every state", () => {
  const cases = { idle: "nx2-o-idle", listening: "nx2-o-listen", thinking: "nx2-o-think", speaking: "nx2-o-speak", working: "nx2-o-work" };
  for (const [status, layer] of Object.entries(cases)) {
    const view = create(<NxOrb status={status} onClick={() => {}} label="Talk" />);
    expect(layerOn(view)).toEqual([layer]);
    expect(view.toJSON().props["data-status"]).toBe(status);
  }
});

it("treats an unknown status as idle", () => {
  const view = create(<NxOrb status="bogus" onClick={() => {}} label="Talk" />);
  expect(layerOn(view)).toEqual(["nx2-o-idle"]);
  expect(view.toJSON().props["data-status"]).toBe("idle");
});

it("is a labelled button that calls onClick, like the app's orb it replaces", () => {
  const onClick = vi.fn();
  const view = create(<NxOrb status="idle" onClick={onClick} label="Talk" />);
  const button = view.toJSON();
  expect(button.type).toBe("button");
  expect(button.props["aria-label"]).toBe("Talk");
  button.props.onClick();
  expect(onClick).toHaveBeenCalledOnce();
});

it("pauses its animations when a screen covers it, and is never focusable when decorative", () => {
  const paused = create(<NxOrb status="thinking" paused onClick={() => {}} label="Talk" />).toJSON();
  expect(paused.props.className).toContain("is-paused");
  const decorative = create(<NxOrb status="speaking" decorative hero />).toJSON();
  expect(decorative.type).toBe("span");
  expect(decorative.props["aria-hidden"]).toBe("true");
  expect(decorative.props.className).toContain("nx2-orb--hero");
  expect(decorative.props.onClick).toBeUndefined();
});
