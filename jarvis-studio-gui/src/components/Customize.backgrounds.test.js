import { expect, it } from "vitest";
import { backgroundOptions } from "./customizeOptions";

it("offers nebula on the phone only and keeps the desktop choices unchanged", () => {
  expect(backgroundOptions(false).map((o) => o.id)).toEqual(["grid", "solid", "aurora", "minimal", "3d"]);
  expect(backgroundOptions(true).map((o) => o.id)).toEqual(["grid", "solid", "aurora", "minimal", "3d", "nebula"]);
});
