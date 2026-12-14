import { IconMail } from "@tabler/icons-react";
import type * as React from "react";
import { BrandMark } from "@/components/marks/brand-mark";
import { Icon } from "@/components/ui/icon";
import { connectorMarkId } from "@/lib/connectors/marks";
import { icons } from "@/lib/icons";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";
import { AppInitial, PluginLogo } from "./plugin-logo";

/**
 * The vendor's own mark from `shared/marks`, the server's uploaded logo, or its initial.
 *
 * The catalogue is the authority for a named app: a server an administrator added by URL has no
 * catalogue entry, so its upload is the only artwork there is. Shared by the Plugins list and
 * Connections so the two cannot draw the same app with two different marks.
 *
 * `glyph` is for an app that is the deployment's own rather than a vendor's — Routines has no
 * trademark and no uploaded logo, so the first letter of its name said nothing where every other
 * row drew artwork. Routines gets its clock here, so every list of apps draws it the same way; any
 * other deployment-owned app passes its own icon.
 */
export function VendorMark({
  id,
  logo,
  name,
  className = "size-5",
  glyph,
  surface = "theme",
}: {
  id: string;
  logo?: string | null;
  name: string;
  className?: string;
  glyph?: React.ReactNode;
  /**
   * What the mark is drawn on: the page (`"theme"`), or a surface that is white in both themes
   * (`"light"`). See `BrandMark`, which a white tile has to tell so the mark does not turn white on
   * it (#374).
   */
  surface?: "theme" | "light";
}) {
  const mark = connectorMarkId(id) ?? id;
  if (markFor(mark))
    return (
      <BrandMark
        className={className}
        id={mark}
        name={name}
        surface={surface}
      />
    );
  if (logo) return <PluginLogo className={className} logo={logo} name={name} />;
  /*
   * EVERY FALLBACK FILLS THE SAME BOX AS THE MARK. The initial and the Routines clock were drawn at
   * their own width, narrower than a logo, so in a list the names of the rows with no artwork
   * started a few pixels to the left of the others.
   */
  if (glyph)
    return (
      <span
        className={cn("inline-grid shrink-0 place-items-center", className)}
      >
        {glyph}
      </span>
    );
  if (id === "routines")
    return (
      <span
        className={cn("inline-grid shrink-0 place-items-center", className)}
      >
        <Icon icon={icons.navigation.routines} size={18} />
      </span>
    );
  // E-mail with an app password (#126) is any provider's mailbox, so it has no brand of its own.
  if (id === "email-app-password")
    return (
      <span
        className={cn("inline-grid shrink-0 place-items-center", className)}
      >
        <Icon icon={IconMail} size={18} />
      </span>
    );
  return <AppInitial className={className} name={name} />;
}
