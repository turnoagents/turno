#!/usr/bin/env bun
/**
 * `bun scripts/remote-frames-browser.ts`
 *
 * The shared frames and the fixed-seed fuzz, in WebKit with an iPhone profile. See
 * `scripts/browser-harness.ts`.
 */
import { runHarness } from "./browser-harness";

const ok = await runHarness("remote-frames.ts", "frames and fuzz");
process.exit(ok ? 0 : 1);
