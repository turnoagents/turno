import type { SVGProps } from "react";

/**
 * The flat, pale surface a component preview sits on.
 *
 * It used to be a large green and pink gradient, which made every preview card read as placeholder
 * artwork instead of the component itself. A plain surface lets the preview be what the Bot would
 * actually draw. It stays pale in both themes, because the previews are drawn for a light page.
 */
export function SettingsItemBackground(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 1200 800"
      preserveAspectRatio="none"
      fill="none"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <rect fill="#f4f5f7" height="800" width="1200" />
    </svg>
  );
}
