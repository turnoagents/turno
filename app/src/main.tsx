import "./lib/zod-jitless";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initialLocale, loadInitialLocaleWithTimeout } from "./i18n";
import { markDevice } from "./lib/device";
import { watchPhoneKeyboard, watchScrollEdge } from "./lib/phone-chrome";
import { registerWebPushWorker } from "./lib/push/web-push";
import { queryClient } from "./query-client";
import { router } from "./router";
import "@copilotkit/react-core/v2/styles.css";
import "./styles.css";

/*
 * Which system this is, before the first paint: the stylesheet's iPhone rules are keyed on the two
 * attributes this writes (see `styles/iphone.css`), so the system font and the notch's padding are
 * right on the first frame rather than after a component mounts.
 */
markDevice();
watchScrollEdge();
watchPhoneKeyboard();
registerWebPushWorker();

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("The application root element could not be found.");
}

const mountRoot = () => {
  createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} context={{ queryClient }} />
      </QueryClientProvider>
    </StrictMode>,
  );
};

void loadInitialLocaleWithTimeout(initialLocale())
  .catch(() => undefined)
  .then(mountRoot);
