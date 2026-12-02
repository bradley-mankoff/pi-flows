/**
 * Oxlint for pi-flows: Cloudflare's preset, plus the six anti-slop rules the preset lacks.
 *
 * Run `npm run lint` to list the findings. This config reports them; it does not fix them.
 */

import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    // Agent tooling and Beads' own hooks and data are not pi-flows source.
    ".agents/**",
    ".beads/**",
    // The vendored anti-slop copy is read and owned as-is; linting it would hold it to our rules.
    "tools/oxlint/anti-slop/**",
  ],
  jsPlugins: [{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" }],
  rules: {
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
});
