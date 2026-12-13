#!/usr/bin/env node
/**
 * Fetches ARVO's built-in Persian voice into the Android phone plugin (git-ignored):
 *
 *   src-tauri/tauri-plugin-phone/android/libs/sherpa-onnx-original.aar  verified official engine
 *   src-tauri/tauri-plugin-phone/android/libs/sherpa-onnx.aar  ARM64-only derived engine
 *   src-tauri/tauri-plugin-phone/android/src/embedded/assets/tts-fa/
 *       VERSION, model.onnx, tokens.txt, espeak-ng-data/…        Piper fa_IR
 *
 * The upstream voice card calls its dataset CC0. This does not establish the license or
 * provenance of every transformed weight and dependency; verify them before distribution.
 *
 * Why a script and not a commit: the voice is ~20 MB and its whole point is to be *inside* the
 * APK, so it is downloaded once at build time (CI, or a dev machine) and packaged as an asset.
 * Without it the plugin still compiles and simply uses the phone's own TextToSpeech engine —
 * see EmbeddedSpeaker.kt / PhonePlugin.kt, which load the voice by reflection only when the
 * assets are present.
 *
 * Both downloads are pinned by SHA-256, so a changed file on the release page fails the build
 * instead of silently shipping something else. Idempotent: skips what is already in place.
 *
 * Run: node scripts/fetch-tts-fa.mjs
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN = join(
  ROOT,
  "jarvis-studio-gui",
  "src-tauri",
  "tauri-plugin-phone",
  "android",
);
const LIBS = join(PLUGIN, "libs");
const ASSETS = join(PLUGIN, "src", "embedded", "assets", "tts-fa");

export const TTS = {
  version: "ganji_adabi-int8-1.13.8",
  // Static-linked: onnxruntime is inside libsherpa-onnx-jni.so, so it cannot collide with the
  // onnxruntime-android the plugin already ships for openWakeWord.
  aar: {
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-static-link-onnxruntime-1.13.8.aar",
    sha256: "b22c3fc1b6a45666d28892bb2f7694beeb77a8362d7ebd77c1a5431ec9435471",
  },
  voice: {
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-fa_IR-ganji_adabi-medium-int8.tar.bz2",
    sha256: "42cc4a913e9e5a703a5a5d758267dd38ae6d86b47d4defad1e826be7885b050c",
    dir: "vits-piper-fa_IR-ganji_adabi-medium-int8",
    onnx: "fa_IR-ganji_adabi-medium.onnx",
  },
  // What Persian (and the odd Latin word: BTC, DXY, API) needs from espeak-ng-data — 1.1 MB of
  // the 19 MB the model tarball carries.
  espeak: [
    "phondata",
    "phonindex",
    "phontab",
    "intonations",
    "fa_dict",
    "en_dict",
    "lang/ira/fa",
    "lang/gmw/en",
  ],
};

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

async function download(url, to, want) {
  if (existsSync(to) && sha256(to) === want) {
    console.log(`✓ ${to.replace(ROOT + "/", "")} (cached)`);
    return;
  }
  mkdirSync(dirname(to), { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      writeFileSync(to, Buffer.from(await res.arrayBuffer()));
      break;
    } catch (err) {
      if (attempt >= 4) throw new Error(`download failed: ${url}: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** (attempt - 1)));
    }
  }
  const got = sha256(to);
  if (got !== want) {
    rmSync(to, { force: true });
    throw new Error(
      `checksum mismatch for ${url}\n  want ${want}\n  got  ${got}\n` +
        `Do not accept the new hash without independently verifying the asset, provenance and license.`,
    );
  }
  console.log(`✓ ${to.replace(ROOT + "/", "")} (sha256 ok)`);
}

// The upstream static-link AAR still ships dynamic onnxruntime libraries for other ABIs.
// AGP merges all library JNI entries before the application's ABI filters are applied, so
// those unused copies conflict with openWakeWord's runtime. Keep the verified upstream archive
// untouched and derive a separate ARM64-only AAR from it for this Android plugin.
function makeArm64Aar(original) {
  const output = join(LIBS, "sherpa-onnx.aar");
  const stamp = join(LIBS, "sherpa-onnx.aar.sha256");
  rmSync(stamp, { force: true });
  cpSync(original, output);
  try {
    const list = () => execFileSync("unzip", ["-Z1", output], { encoding: "utf8" }).split("\n");
    const before = list();
    const unused = ["armeabi-v7a", "x86", "x86_64"]
      .filter((abi) => before.some((name) => name.startsWith(`jni/${abi}/`)))
      .map((abi) => `jni/${abi}/*`);
    if (unused.length) execFileSync("zip", ["-d", output, ...unused]);
    const after = list();
    if (!after.includes("jni/arm64-v8a/libsherpa-onnx-jni.so") ||
        after.some((name) => /^jni\/(armeabi-v7a|x86|x86_64)\//.test(name))) {
      throw new Error("ARM64-only sherpa archive has unexpected JNI entries");
    }
    writeFileSync(stamp, `${sha256(output)}\n`);
    console.log("✓ derived ARM64-only sherpa AAR from the verified official archive");
  } catch (err) {
    rmSync(output, { force: true });
    throw err;
  }
}

function copyVoice(tarball) {
  // The archive itself is in tts-fetch; only clear a separate extraction directory.
  // Removing tts-fetch here would delete the verified archive before tar can read it.
  const dl = join(PLUGIN, "tts-fetch", "unpacked");
  rmSync(dl, { recursive: true, force: true });
  mkdirSync(dl, { recursive: true });
  execFileSync("tar", ["xjf", tarball, "-C", dl]);
  const src = join(dl, TTS.voice.dir);
  if (!existsSync(join(src, TTS.voice.onnx))) {
    throw new Error(`voice model not found in the tarball: ${TTS.voice.onnx}`);
  }
  rmSync(ASSETS, { recursive: true, force: true });
  mkdirSync(join(ASSETS, "espeak-ng-data"), { recursive: true });
  cpSync(join(src, TTS.voice.onnx), join(ASSETS, "model.onnx"));
  cpSync(join(src, "tokens.txt"), join(ASSETS, "tokens.txt"));
  for (const file of TTS.espeak) {
    mkdirSync(dirname(join(ASSETS, "espeak-ng-data", file)), { recursive: true });
    cpSync(join(src, "espeak-ng-data", file), join(ASSETS, "espeak-ng-data", file), {
      recursive: true,
    });
  }
  writeFileSync(join(ASSETS, "VERSION"), `${TTS.version}\n`);
  rmSync(dl, { recursive: true, force: true });
}

async function main() {
  const stamp = join(ASSETS, "VERSION");
  const aar = join(LIBS, "sherpa-onnx.aar");
  const aarOriginal = join(LIBS, "sherpa-onnx-original.aar");
  const aarStamp = join(LIBS, "sherpa-onnx.aar.sha256");
  const complete =
    existsSync(stamp) &&
    readFileSync(stamp, "utf8").trim() === TTS.version &&
    existsSync(join(ASSETS, "model.onnx")) &&
    existsSync(join(ASSETS, "tokens.txt")) &&
    TTS.espeak.every((file) => existsSync(join(ASSETS, "espeak-ng-data", file))) &&
    existsSync(aarOriginal) && sha256(aarOriginal) === TTS.aar.sha256 &&
    existsSync(aar) && existsSync(aarStamp) &&
    sha256(aar) === readFileSync(aarStamp, "utf8").trim();
  if (complete) {
    console.log(`✓ built-in Persian voice ${TTS.version} already fetched`);
    return;
  }

  const tarball = join(PLUGIN, "tts-fetch", "voice.tar.bz2");
  await download(TTS.aar.url, aarOriginal, TTS.aar.sha256);
  makeArm64Aar(aarOriginal);
  await download(TTS.voice.url, tarball, TTS.voice.sha256);
  copyVoice(tarball);
  rmSync(join(PLUGIN, "tts-fetch"), { recursive: true, force: true });

  const size = statSync(join(LIBS, "sherpa-onnx.aar")).size;
  console.log(
    `✓ built-in Persian voice ${TTS.version} → ${join("src-tauri", "tauri-plugin-phone", "android")}/ ` +
      `(engine ${(size / 1e6).toFixed(1)} MB, arm64 only)`,
  );
  console.log("  Now build: npx tauri android build --apk --target aarch64");
}

main().catch((err) => {
  console.error(`✗ ${err.message}`);
  process.exit(1);
});
