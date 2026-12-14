/**
 * Native-only generative UI entry, kept separate from `./generative-ui.ts` so files imported by
 * the transcript (`canvas.tsx`, `surface-lifecycle.ts`) never pull in CopilotKit's DOM catalog
 * (whose `Map` imports `maplibre-gl`, which Turno does not ship).
 *
 * Ported from CopilotKit/OpenBot #3117, commit a1e6dc66 (MIT).
 *
 * The installed `@copilotkit/react-core` 1.85.0 has no `v2/generative-ui/native` subpath (its
 * `exports` map lists `./v2` and `./v2/generative-ui` only), and it does not export `SurfaceView`.
 * `GenerativeUISurface` is the public surface renderer in 1.85.0: it registers the target and draws
 * the same `SurfaceView` internally, so the canvas uses it instead of a private export.
 */
export {
  GenerativeUISurface,
  useGenerativeUIRuntime,
} from "@copilotkit/react-core/v2/generative-ui";
