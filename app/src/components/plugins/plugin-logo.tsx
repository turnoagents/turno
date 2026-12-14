import { IconPlug } from "@tabler/icons-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * An app's logo, or its initial where it has none.
 *
 * The initial rather than a generic plug because a list of apps that all show the same plug is a
 * column of identical tiles, which tells nobody anything; "T" and "G" at least tell Todoist from
 * GitHub at a glance. The plug is left only for a caller with no name to take an initial from.
 */
export function PluginLogo({
  logo,
  name,
  className,
}: {
  logo?: string | null;
  name?: string;
  /** The box the logo fills, where a list wants it the same as its other marks. Default 24 px. */
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!logo || failedUrl === logo) {
    return name ? (
      <AppInitial className={className} name={name} />
    ) : (
      <IconPlug className="size-4" />
    );
  }

  return (
    <img
      alt=""
      src={logo}
      className={cn("size-6 object-contain", className)}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailedUrl(logo)}
    />
  );
}

/**
 * The first letter of an app's name, drawn where its logo would go. Hidden from screen readers: the
 * row's title already says the name.
 *
 * With a `className` it is a box of that size with the letter centred in it, the same box the app's
 * mark would fill, so a row with no artwork lines its name up with the rows that have it.
 */
export function AppInitial({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const initial = name.trim().charAt(0).toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "font-medium text-sm leading-none",
        className && "inline-grid shrink-0 place-items-center",
        className,
      )}
    >
      {initial || "?"}
    </span>
  );
}
