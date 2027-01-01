/* Background choices offered in Customize. "nebula" is the NEX design background (NxBackdrop)
   and is offered on the phone only, so the desktop choices stay exactly as they were.
   Kept in a plain module so Customize.jsx exports only its component. */
const DESKTOP_AND_PHONE = [
  { id: "grid", label: "Grid" },
  { id: "solid", label: "Glow" },
  { id: "aurora", label: "Aurora" },
  { id: "minimal", label: "Minimal" },
  { id: "3d", label: "3D" },
];
const PHONE_ONLY = [{ id: "nebula", label: "Nebula" }];

export function backgroundOptions(isPhone) {
  return isPhone ? [...DESKTOP_AND_PHONE, ...PHONE_ONLY] : DESKTOP_AND_PHONE;
}
