import { describe, expect, test } from "bun:test";
import {
  catalogueEntry,
  classifyTool,
  hostAdmissible,
  resolveServerUrl,
} from "../src/plugins/catalogue";

/**
 * #144, decisão do CEO: um conector só para o Microsoft 365, o Work IQ MCP. Host e caminho fixos,
 * Entra delegado com consentimento de administrador, e a apresentação como a suíte — sem selo de
 * prévia e sem o aviso de "não testado" dos servidores por app que ele substitui.
 */

const entry = catalogueEntry("microsoft-365");

describe("Microsoft 365 through Work IQ", () => {
  test("one entry, at the endpoint the vendor publishes", () => {
    expect(entry).not.toBeNull();
    expect(entry?.host).toBe("https://workiq.svc.cloud.microsoft");
    expect(entry?.path).toBe("/mcp");
    expect(resolveServerUrl("microsoft-365")).toEqual({
      url: "https://workiq.svc.cloud.microsoft/mcp",
      entry,
    });
  });

  test("the host is fixed: any other one is refused", () => {
    expect(hostAdmissible(entry!, "https://workiq.svc.cloud.microsoft")).toBe(
      true,
    );
    for (const other of [
      "https://agent365.svc.cloud.microsoft",
      "https://login.microsoftonline.com",
      "https://workiq.svc.cloud.microsoft.evil.test",
      "https://evil.test",
      "http://workiq.svc.cloud.microsoft",
    ]) {
      expect(hostAdmissible(entry!, other)).toBe(false);
    }
  });

  test("a host offered by a caller cannot move the server", () => {
    expect(resolveServerUrl("microsoft-365", "https://evil.test")?.url).toBe(
      "https://workiq.svc.cloud.microsoft/mcp",
    );
  });

  test("the path is the catalogue's own, exactly /mcp", () => {
    const url = resolveServerUrl("microsoft-365")?.url ?? "";
    expect(url.endsWith("/mcp")).toBe(true);
    expect(url).not.toContain("//mcp");
    expect(url.slice("https://workiq.svc.cloud.microsoft".length)).toBe("/mcp");
  });

  test("delegated Entra auth, with the Work IQ scope and a refresh token", () => {
    expect(entry?.auth.kind).toBe("user-oauth");
    if (entry?.auth.kind !== "user-oauth") return;
    expect(entry.auth.authorizationUrl).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(entry.auth.tokenUrl).toBe(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    );
    expect(entry.auth.scopes).toContain(
      "api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask",
    );
    expect(entry.auth.scopes).toContain("offline_access");
    // The deployment never registers itself at Microsoft; the tenant's admin does.
    expect(entry.auth.clientRegistration).toBeUndefined();
    expect(entry.auth.registrationUrl).toBeUndefined();
  });

  test("presented as the suite: no untested flag and no preview version", () => {
    expect(entry?.untested).toBeUndefined();
    expect(entry?.version).toBeUndefined();
    expect(entry?.title).toBe("Microsoft 365");
    expect(entry?.vendor).toBe("Microsoft");
    expect(entry?.category).toBe("Productivity");
  });

  test("the four mutating tools are writes; the reads stay reads", () => {
    expect(entry?.writeTools).toEqual([
      "create_entity",
      "update_entity",
      "delete_entity",
      "do_action",
    ]);
    for (const tool of ["fetch", "fetch_blob", "call_function", "retrieve"]) {
      expect(classifyTool(entry, tool, true, null)).toBe("read");
    }
    for (const tool of ["create_entity", "update_entity", "delete_entity"]) {
      expect(classifyTool(entry, tool, true, null)).toBe("write");
    }
  });
});
