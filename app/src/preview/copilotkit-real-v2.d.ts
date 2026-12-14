// The preview build's alias for the real CopilotKit v2 (vite.preview.config.ts): the stub re-exports
// it and overrides only what the preview has no server for.
declare module "copilotkit-real-v2" {
  export * from "@copilotkit/react-core/v2";
}
