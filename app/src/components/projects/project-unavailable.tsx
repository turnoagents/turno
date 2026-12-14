import { useTranslation } from "react-i18next";
import { PageShell } from "@/components/layout/page-shell";
import { parentLink } from "@/components/layout/parent-place";

/** The two answers a project can give before there is anything to draw: gone, or not yours. */
export function ProjectUnavailablePage({ status }: { status: 403 | 404 }) {
  const { t } = useTranslation();
  const missing = status === 404;
  return (
    <PageShell
      backButton={{
        label: t("Projects"),
        linkProps: parentLink("/projects"),
      }}
      title={missing ? t("Project not found") : t("Project")}
    >
      <p
        className={
          missing
            ? "mt-6 text-muted-foreground text-sm"
            : "mt-6 text-destructive text-sm"
        }
        role="alert"
      >
        {missing
          ? t("This project doesn't exist, or it was deleted.")
          : t("You don't have access to this project.")}
      </p>
    </PageShell>
  );
}
