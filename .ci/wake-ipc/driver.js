import { invoke } from "@tauri-apps/api/core";
import { WakeWordListener } from "../brain/platform/wakeword.ts";

const nativeInvoke = window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__);
window.__WAKE_IPC_HARNESS__ = {
  calls: [], listener: null, sttBlobs: [], commands: [],
  async poll() { return await invoke("plugin:phone|poll_wake_word"); },
  async startListener() {
    this.calls.length = 0; this.sttBlobs.length = 0; this.commands.length = 0;
    window.__TAURI_INTERNALS__.invoke = (cmd, args) => {
      this.calls.push({ cmd, args });
      return nativeInvoke(cmd, args);
    };
    this.listener = new WakeWordListener({
      isBusy: () => false,
      transcribe: async (blob) => { const data = new Uint8Array(await blob.arrayBuffer()); const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).map(x => x.toString(16).padStart(2, '0')).join(''); this.sttBlobs.push({ blob, size: blob.size, sha256: hash }); return "Hey Nex open settings"; },
      onCommand: (text) => { this.commands.push(text); },
      onError: (message) => { this.commands.push(`ERROR:${message}`); },
    });
    this.listener.start();
    return { started: true };
  },
  snapshot() { return { calls: this.calls, sttCount: this.sttBlobs.length, sttSizes: this.sttBlobs.map(x => x.size), sttSha256: this.sttBlobs.map(x => x.sha256), commands: this.commands, handling: this.listener?.handling ?? null }; },
  stop() { this.listener?.stop(); this.listener = null; },
};
