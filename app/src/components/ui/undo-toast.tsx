import { Toast as ToastPrimitive } from "@base-ui/react/toast";
import { useTranslation } from "react-i18next";

/*
 * The undo notice of the Figma (Rotinas 142:354398 and 142:350256, "Aviso · desfazer"): one dark
 * pill at the bottom centre, the sentence, a bold Undo and the ⌘Z key. Its own manager and viewport,
 * so the ordinary notices keep their corner and their card while every "done, undo?" in the app reads
 * the same. `undoToast.add({ title, actionProps: { onClick } })`; the press label is always Undo.
 */
export const undoToast = ToastPrimitive.createToastManager();

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

function UndoToastList() {
  const { t } = useTranslation();
  const { toasts } = ToastPrimitive.useToastManager();
  return toasts.map((item) => (
    <ToastPrimitive.Root
      className="pointer-events-auto absolute bottom-0 left-1/2 flex h-10 -translate-x-1/2 items-center gap-3 rounded-[10px] bg-(--bg-inverse) pr-2 pl-3.5 text-(--text-inverse) shadow-[0_12px_16px_#1a1a2624] outline-none transition-[opacity,translate] duration-200 data-ending-style:translate-y-2 data-ending-style:opacity-0 data-starting-style:translate-y-2 data-starting-style:opacity-0 data-limited:opacity-0"
      data-slot="undo-toast"
      key={item.id}
      toast={item}
    >
      <ToastPrimitive.Title className="whitespace-nowrap font-normal text-[13px]" />
      <ToastPrimitive.Action className="flex h-7 items-center rounded-md px-2.5 font-semibold text-[13px] outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60">
        {t("Undo")}
      </ToastPrimitive.Action>
      <kbd className="rounded-[4px] border border-current px-[5px] py-px font-sans text-[11px] leading-[normal]">
        {isMac ? "⌘Z" : "Ctrl Z"}
      </kbd>
    </ToastPrimitive.Root>
  ));
}

export function UndoToaster() {
  return (
    <ToastPrimitive.Provider limit={1} toastManager={undoToast}>
      <UndoViewport />
    </ToastPrimitive.Provider>
  );
}

function UndoViewport() {
  const { t } = useTranslation();
  return (
    <ToastPrimitive.Portal>
      <ToastPrimitive.Viewport
        aria-label={t("Undo")}
        className="pointer-events-none fixed inset-x-0 bottom-5 z-60 mx-auto h-10 w-full max-w-[calc(100vw-2rem)] outline-none"
      >
        <UndoToastList />
      </ToastPrimitive.Viewport>
    </ToastPrimitive.Portal>
  );
}
