import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import i18n from "@/i18n";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { settleReactWork } from "./settle-react-work";

/*
 * The sidebar's hidden labels (the trigger's screen-reader text, the rail's name and its hover tip)
 * and the dialogs' close buttons are read aloud and shown on hover, so they read in the person's
 * language like everything else. They used to be English in a Portuguese install.
 */
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the sidebar trigger and rail speak Portuguese", async () => {
  await i18n.changeLanguage("pt-BR");
  const view = render(
    <SidebarProvider>
      <Sidebar>
        <SidebarRail />
      </Sidebar>
      <SidebarTrigger />
    </SidebarProvider>,
  );
  const text = view.container.textContent ?? "";
  expect(text).toContain("Alternar barra lateral");
  expect(text).not.toContain("Toggle");
  const rail = view.container.querySelector('[data-slot="sidebar-rail"]');
  expect(rail?.getAttribute("aria-label")).toBe("Alternar barra lateral");
  expect(rail?.getAttribute("title")).toBe(
    "Arraste para redimensionar, clique para ocultar",
  );
});
