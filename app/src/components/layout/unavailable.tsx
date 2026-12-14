import { IconCloudOff } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PageEmpty } from "./page-shell";

/**
 * A feature whose server route is absent here: no error, no button that would fail. The page can
 * keep its title and explain the absence in place.
 */
export function UnavailableState({
  children,
  title,
}: {
  children?: ReactNode;
  title?: string;
}) {
  const { t } = useTranslation();
  return (
    <PageEmpty
      icon={IconCloudOff}
      title={title ?? t("Unavailable in this installation")}
    >
      {children ?? t("This feature isn't available in this installation.")}
    </PageEmpty>
  );
}
