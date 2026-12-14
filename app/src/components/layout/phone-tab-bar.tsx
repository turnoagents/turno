import { Link, useRouterState } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNeedsYou } from "@/components/needs-you/needs-you";
import { Badge } from "@/components/ui/badge";
import { useIsMobile } from "@/hooks/use-mobile";
import { deviceHere } from "@/lib/device";
import { icons } from "@/lib/icons";
import {
  isNavigationLink,
  type NavigationLink,
  useNavigationItems,
} from "@/lib/navigation";
import { resetScrollEdge } from "@/lib/phone-chrome";
import { isOpenConversation } from "@/lib/phone-route";
import { waitsOnYou } from "@/lib/tasks/groups";
import { cn } from "@/lib/utils";

/** How many pending items a tab badge shows before it folds to "9+". */
const BADGE_MAX = 9;

/**
 * The bottom tab bar, drawn only on a phone inside the installed web app (CEO, 15/11: "a barra de
 * abas embaixo").
 *
 * WHY ONLY THE IPHONE, INSTALLED. In a browser tab the browser's own chrome already sits at the
 * bottom, and a second bar costs a phone the height of two toolbars on the smallest screens; on a
 * computer the sidebar is the navigation and a tab bar would be a second one. The installed app has
 * no browser chrome and no sidebar — the drawer is behind the menu button — so this is the one place
 * the destinations are a tap away, which is what the home-screen app loses otherwise.
 *
 * AND NOT ON ANDROID YET. Android's own idiom is a navigation bar, but the CEO asked for the
 * iPhone's manner first and the Android app is a native APK later (MOBILE, #122). Drawing Apple's
 * bar on Android now would be the wrong manner twice — so this waits for the Android pass rather
 * than pretending one system's answer fits the other.
 *
 * FOUR TABS, NOT SIX. Conversations, Tasks, Agents and Routines are the four places a phone is used
 * from (CEO, 24/11, #484); Settings left the bar and stays in the drawer behind the menu button.
 * "Chats" in English, not "Conversations", which touched the edges of its tab (CEO, 24/11). Four keeps every label on one line at 390px, which five does not, and it is the count iOS puts in
 * a bar. Tasks carries the count of what waits on the person, from the same `useNeedsYou` the tasks
 * screen reads.
 *
 * IT LEAVES A CONVERSATION OPEN (#484). Inside `/channel/<id>` and `/group/<id>` the bar is not
 * drawn — the manner of every iOS chat app — and `data-phone-tabs="off"` on the root makes the
 * stylesheet give the message pill the room the bar used to reserve.
 *
 * It obeys iOS's own layout: the notch's inset is padding on the bar itself, so the labels never sit
 * under the home indicator, and it is a `nav` with `aria-current`, not a row of buttons that happen
 * to link.
 */
export function PhoneTabBar() {
  const device = deviceHere();
  const mobile = useIsMobile();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // A page opens at its top, with its large title showing, whatever the last page's scroll was.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the trigger.
  useEffect(() => resetScrollEdge(), [pathname]);

  const framed =
    device.family === "ios" && device.install === "installed" && mobile;
  const conversation = isOpenConversation(pathname);

  /*
   * The bar is fixed, and the page reserves its height; hiding only the component would leave the
   * pill floating above an empty strip. The stylesheet reads this attribute to shrink that reserve
   * to the home indicator and one gap. It is written before paint so entering a conversation does
   * not show the gap for a frame, and taken away when the bar comes back.
   */
  useLayoutEffect(() => {
    if (!framed || !conversation) return;
    const root = document.documentElement;
    root.setAttribute("data-phone-tabs", "off");
    return () => root.removeAttribute("data-phone-tabs");
  }, [framed, conversation]);

  if (!framed || conversation) return null;
  return <PhoneTabs />;
}

/** The four destinations, drawn only after the shell has said the bar belongs here. */
function PhoneTabs() {
  const { t } = useTranslation();
  const items = useNavigationItems();
  const needs = useNeedsYou();
  const reduceMotion = useReducedMotion();
  const [pressed, setPressed] = useState<string | null>(null);
  const pressFallback = useRef<number | undefined>(undefined);
  const clearPress = () => {
    if (pressFallback.current !== undefined) {
      window.clearTimeout(pressFallback.current);
      pressFallback.current = undefined;
    }
  };
  /*
   * THE TOUCH IS THE FIRST DESTINATION (#492). The capsule moves on pointerdown, before the route
   * is asked for; a short fallback returns it to the route the person is actually on when the
   * navigation never comes. A successful route change clears it in the effect below.
   */
  const press = (id: string) => {
    clearPress();
    setPressed(id);
    pressFallback.current = window.setTimeout(() => {
      pressFallback.current = undefined;
      setPressed(null);
    }, 1_000);
  };
  useEffect(
    () => () => {
      if (pressFallback.current !== undefined)
        window.clearTimeout(pressFallback.current);
    },
    [],
  );
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const path = pathname.replace(/\/+$/, "") || "/";
  const inSection = (root: string) =>
    path === root || path.startsWith(`${root}/`);
  const find = (id: string) =>
    items.filter(isNavigationLink).find((item) => item.id === id);

  /* A tab whose destination this deployment hides is not drawn, rather than sending somebody to a
   * page that refuses them. Conversations is the home: it has no navigation entry of its own (the
   * sidebar reaches it through the product's name), so it takes the chat icon the roster uses. */
  const tabs: Array<{
    id: "conversations" | "tasks" | "agents" | "routines";
    icon: NavigationLink["icon"];
    label: string;
    to: "/" | "/tasks/board" | "/bots" | "/routines";
    current: boolean;
  }> = [
    {
      current: path === "/",
      icon: icons.sidebar.chats,
      id: "conversations",
      label: t("Chats"),
      to: "/",
    },
    {
      current: inSection("/tasks"),
      icon: find("tasks")?.icon ?? icons.navigation.tasks,
      id: "tasks",
      label: t("Tasks"),
      to: "/tasks/board",
    },
    {
      current: inSection("/bots"),
      icon: find("bots")?.icon ?? icons.navigation.bots,
      id: "agents",
      label: t("Agents"),
      to: "/bots",
    },
    {
      current: inSection("/routines"),
      icon: find("routines")?.icon ?? icons.navigation.routines,
      id: "routines",
      label: t("Routines"),
      to: "/routines",
    },
  ];

  // What the person has to read, answer or try again. A task still running is not a pending one.
  const pending = needs.tasks.filter(({ status }) => waitsOnYou(status)).length;
  const badge =
    pending > 0 ? (pending > BADGE_MAX ? "9+" : String(pending)) : null;
  // The touch moves the capsule before the route does; when the route arrives for that tab, the
  // pressed copy gives way to it, and a failed navigation is undone by the fallback above.
  const currentId = tabs.find((tab) => tab.current)?.id ?? null;
  useEffect(() => {
    if (!pressed) return;
    if (pressed === currentId) {
      if (pressFallback.current !== undefined) {
        window.clearTimeout(pressFallback.current);
        pressFallback.current = undefined;
      }
      setPressed(null);
    }
  }, [pressed, currentId]);
  const indicator = pressed ?? currentId;

  return (
    <nav
      aria-label={t("Main sections")}
      className="phone-tabs"
      data-slot="phone-tabs"
    >
      {tabs.map((tab) => {
        const label =
          tab.id === "tasks" && badge
            ? t("Tasks, {{count}} waiting for you", { count: pending })
            : undefined;
        return (
          <Link
            activeOptions={{ exact: true }}
            activeProps={{
              "aria-current": "page",
              className: "phone-tab is-current",
            }}
            aria-current={tab.current ? "page" : undefined}
            aria-label={label}
            className={cn(
              "phone-tab",
              tab.current && "is-current",
              indicator === tab.id && "is-indicator",
            )}
            data-tour={
              // Conversations is the page the tour starts on; the other three are stops (#504).
              tab.id === "conversations" ? undefined : tab.id
            }
            key={tab.id}
            onPointerCancel={() => {
              clearPress();
              setPressed(null);
            }}
            onPointerDown={() => press(tab.id)}
            onPointerLeave={() => {
              clearPress();
              setPressed(null);
            }}
            to={tab.to}
          >
            {indicator === tab.id ? (
              <motion.span
                aria-hidden
                className="phone-tab-pill"
                layoutId="phone-tab-pill"
                transition={
                  reduceMotion
                    ? { duration: 0 }
                    : { damping: 38, mass: 0.9, stiffness: 420, type: "spring" }
                }
              />
            ) : null}
            <span className="relative flex">
              <tab.icon />
              {tab.id === "tasks" && badge ? (
                <Badge
                  aria-hidden
                  className="pointer-events-none absolute -top-1.5 -right-2 h-4 min-w-4 rounded-full px-1 text-[10px] leading-none"
                  count
                  size="sm"
                  solid
                  tone="caution"
                >
                  {badge}
                </Badge>
              ) : null}
            </span>
            <span>{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
