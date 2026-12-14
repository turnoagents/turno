import { INSTALL_HEADER } from "../../src/install-token";

/**
 * The installation secret tests present, in one place.
 *
 * The v3 gate refuses the administrator on a single-user deployment without the app's secret, and
 * that is the product's rule: tests must present it, not turn it off. A test that builds a
 * single-user config puts this token in `OPENBOT_INSTALL_TOKEN`, and `withInstall` adds the header
 * to the requests of a test app. A test that needs to prove the refusal uses the raw app or a
 * request without the header.
 *
 * This file is test-only. Nothing in `src/` imports it.
 */
export const TEST_INSTALL_TOKEN =
  "openbot-test-install-token-0123456789abcdef" as const;

export function installHeaders(
  extra: Record<string, string> = {},
): Record<string, string> {
  return { [INSTALL_HEADER]: TEST_INSTALL_TOKEN, ...extra };
}

/** An app whose every request carries the installation secret. */
export function withInstall<T>(app: T): T {
  const target = app as unknown as {
    request(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
  const original = target.request.bind(target);
  target.request = (input: RequestInfo | URL, init?: RequestInit) => {
    // A `Request` carries its own headers; `init` replaces them entirely, so both are read.
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set(INSTALL_HEADER, TEST_INSTALL_TOKEN);
    return original(input, { ...init, headers });
  };
  return app;
}

/** The `InstallConfig` a test passes to `createDevRequireUser` directly. */
export const TEST_INSTALL_CONFIG = { token: TEST_INSTALL_TOKEN } as const;
