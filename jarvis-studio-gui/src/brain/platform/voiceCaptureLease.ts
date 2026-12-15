import { invoke } from "@tauri-apps/api/core";
let queue: Promise<unknown> = Promise.resolve();
/** Prevent the native wake recorder from competing with a foreground call/AEC mic.
 * Uses an expiring native lease, not a persisted setting or another foreground service. */
export function setVoiceCaptureLease(active: boolean): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return Promise.resolve();
  const work = queue.then(async () => {
    const result = await invoke<{ ok?: boolean }>("plugin:phone|start_wake_word", { resetUserStop: false, captureActive: active });
    if (result?.ok !== true) throw new Error("Native voice capture lease was not confirmed.");
  });
  queue = work.catch(() => {});
  return work;
}
