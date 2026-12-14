import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { LazyBlockErrorBoundary } from "@/components/ui/lazy-block-error-boundary";
import { Skeleton } from "@/components/ui/skeleton";
import type { A2UIChartProps } from "./a2ui-chart";
import type { A2UIExplorerComponentProps } from "./a2ui-explorer";

const A2UIChartImpl = lazy(() =>
  import("./a2ui-chart").then((mod) => ({ default: mod.A2UIChart })),
);

const A2UIExplorerImpl = lazy(() =>
  import("./a2ui-explorer").then((mod) => ({ default: mod.A2UIExplorer })),
);

/**
 * Lazy-loaded Recharts Chart wrapper so Recharts is fetched only when a chart surface renders.
 */
export function LazyA2UIChart(props: A2UIChartProps) {
  const { t } = useTranslation();
  const height =
    typeof props.height === "number" && props.height > 0 ? props.height : 240;
  return (
    <LazyBlockErrorBoundary message={t("Couldn't load this chart.")}>
      <Suspense
        fallback={
          <Skeleton
            aria-busy="true"
            className="w-full rounded-md"
            style={{ height }}
          />
        }
      >
        <A2UIChartImpl {...props} />
      </Suspense>
    </LazyBlockErrorBoundary>
  );
}

/**
 * Lazy-loaded Explorer wrapper so its Recharts curve dependency stays out of the initial bundle.
 */
export function LazyA2UIExplorer(props: A2UIExplorerComponentProps) {
  const { t } = useTranslation();
  return (
    <LazyBlockErrorBoundary message={t("Couldn't load this explorer.")}>
      <Suspense
        fallback={
          <Skeleton aria-busy="true" className="h-[220px] w-full rounded-md" />
        }
      >
        <A2UIExplorerImpl {...props} />
      </Suspense>
    </LazyBlockErrorBoundary>
  );
}
