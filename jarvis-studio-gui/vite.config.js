import { defineConfig } from "vite";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { jarvisCorePlugin } from "./core/build.mjs";

const host = process.env.TAURI_DEV_HOST;

// KaTeX's stylesheet lists every font three times (woff2, woff, ttf). The WebView only
// ever loads woff2, so the other two would be ~900 kB of the APK nobody reads.
function katexWoff2Only() {
  return {
    name: "katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]katex[\\/]dist[\\/]katex(\.min)?\.css(\?|$)/.test(id)) return null;
      return code.replace(
        /,\s*url\([^)]*\.woff\) format\("woff"\)|,\s*url\([^)]*\.ttf\) format\("truetype"\)/g,
        "",
      );
    },
  };
}

function requireOfflineModel() {
  return {
    name: "require-offline-vosk-model",
    buildStart() {
      if (process.env.VITE_VOSK_OFFLINE !== "1") return;
      const model = fileURLToPath(new URL("./public/vosk/fa-model.tar.gz", import.meta.url));
      if (!existsSync(model) || !statSync(model).isFile() || statSync(model).size === 0) {
        throw new Error("Offline Vosk model missing. Run scripts/prepare-vosk-browser-model.py before this build.");
      }
    },
  };
}

// Build identity for the turn timeline export (NEX-M7-04). CI passes GITHUB_SHA; local builds get null.
const BUILD_SHA = process.env.GITHUB_SHA || "";
const APP_VERSION = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

export default defineConfig({
  define: {
    __NEX_BUILD_SHA__: JSON.stringify(BUILD_SHA),
    __NEX_APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  // Fail before compiling the Rust core if the requested trial cannot bundle its model.
  plugins: [requireOfflineModel(), jarvisCorePlugin(), katexWoff2Only(), react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**", "**/core/target/**"] },
  },
});
