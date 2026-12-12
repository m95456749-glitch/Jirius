import { defineConfig } from "vitest/config";

// These isolated queue tests do not depend on the Rust/WASM brain.
export default defineConfig({ test: { environment: "node" } });
