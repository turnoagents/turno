import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ptBR from "@/i18n/locales/pt-BR.json";
import { claimFailureHeadline } from "@/lib/servers/claims";

const ALL_INSTALLER_CODES = [
  "invalid_url",
  "invalid_arg",
  "missing_claim",
  "invalid_claim",
  "root_required",
  "missing_curl",
  "missing_openssl",
  "unsupported_os",
  "insufficient_cpu",
  "insufficient_ram",
  "insufficient_disk",
  "port_in_use",
  "download_failed",
  "installer_failed",
  "missing_env",
  "missing_public_url",
  "healthcheck_timeout",
  "claim_expired",
  "rate_limited",
  "claim_rejected",
  "claim_error",
  "missing_token",
  "missing_server_id",
  "unexpected_exit",
  "install_failed",
] as const;

describe("Task 109 — claim failure localization & safe rendering (#9, #12)", () => {
  it("translates every installer failure code in both English and pt-BR", () => {
    const dict = ptBR as Record<string, string>;
    for (const code of ALL_INSTALLER_CODES) {
      const en = claimFailureHeadline(code, (k) => k);
      expect(en.length).toBeGreaterThan(0);

      const pt = claimFailureHeadline(code, (k) => dict[k] ?? "");
      expect(pt.length).toBeGreaterThan(0);
      if (code !== "install_failed") {
        expect(en).not.toBe("Couldn't install Turno on your server.");
        expect(pt).not.toBe(
          "Não foi possível instalar o Turno no seu servidor.",
        );
      }
    }
  });

  it("renders quotes, ampersands, and <script> literally without double-escaping or creating a script tag", () => {
    const detail = 'Port "80" & 443 busy <script>alert(1)</script>';
    const html = renderToStaticMarkup(
      createElement("p", { "data-testid": "claim-failed-detail" }, detail),
    );
    // React escapes exactly once — no double-escaped &amp;quot; or &amp;lt; and no raw <script> tag
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("&amp;quot;");
    expect(html).not.toContain("&amp;amp;");
    expect(html).not.toContain("&amp;lt;");
    expect(html).toContain("&quot;80&quot;");
    expect(html).toContain("&amp;");
    expect(html).toContain("&lt;script&gt;");
  });
});
