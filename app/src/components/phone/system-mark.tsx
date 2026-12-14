import {
  IconBrandAndroid,
  IconBrandApple,
  IconDevices,
} from "@tabler/icons-react";
import { cn } from "@/lib/utils";

/**
 * The phone's own system, as its mark: Apple for an iPhone or an iPad, Android for an Android.
 *
 * A generic handset says nothing; the mark is what lets a person find "the iPhone" in a list of
 * three at a glance. Tabler's brand glyphs are the stand-in here — the official artwork is not in
 * the tree, and copying it in would be a licence question for the Atlas, not for this screen.
 *
 * Shared by the authorized list, the pending request and the computer's approval pop-up: the mark
 * must not change between the row that asks and the row that is approved.
 */
export function SystemMark({
  name,
  system,
  className = "size-4",
}: {
  name: string;
  system?: string | null;
  /** The icon's own size and colour; the caller owns the container. */
  className?: string;
}) {
  const identity = `${name} ${system ?? ""}`;
  if (/iphone|ipad|ios/i.test(identity))
    return (
      <IconBrandApple
        aria-hidden
        className={cn(className, "text-foreground")}
        data-system="ios"
      />
    );
  if (/android/i.test(identity))
    return (
      <IconBrandAndroid
        aria-hidden
        className={cn(className, "text-foreground")}
        data-system="android"
      />
    );
  return (
    <IconDevices
      aria-hidden
      className={cn(className, "text-muted-foreground")}
      data-system="generic"
    />
  );
}
