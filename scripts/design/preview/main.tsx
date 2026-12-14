import i18n from "i18next";
import { createRoot } from "react-dom/client";
import { initReactI18next } from "react-i18next";
import ptBR from "../../../app/src/i18n/locales/pt-BR.json";
import newKeys from "../screens/tarefas-390.i18n.json";
import "./preview.css";
import { Tarefas390 } from "./tarefas-390";

/*
 * The bench for the Figma pilot: the generated 390 screen, drawn with the app's own stylesheet and
 * components, on a page of its own so nothing else has to boot. `?theme=dark` renders the same code
 * under `.dark`; the size is the frame's own (390 × 844), so the capture lines up with Figma's.
 *
 * The copy comes from the app's real `pt-BR.json`, read here and never written: the keys the frame
 * needs and the app does not have yet live in `screens/tarefas-390.i18n.json`, and the merge below
 * is what keeps the pilot from editing the app's locale file.
 */
const params = new URLSearchParams(window.location.search);
const dark = params.get("theme") === "dark";
document.documentElement.classList.toggle("dark", dark);

await i18n.use(initReactI18next).init({
  lng: "pt-BR",
  fallbackLng: "pt-BR",
  resources: { "pt-BR": { translation: { ...ptBR, ...newKeys } } },
  interpolation: { escapeValue: false },
});
document.documentElement.lang = "pt-BR";

const root = document.getElementById("root");
if (!root) throw new Error("the bench has no #root");

createRoot(root).render(
  <div className="flex min-h-screen justify-center bg-neutral-200 p-0">
    <div className="h-[844px] w-[390px] overflow-hidden bg-background">
      <Tarefas390 />
    </div>
  </div>,
);
