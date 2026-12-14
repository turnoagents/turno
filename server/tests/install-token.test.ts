import { afterAll, describe, expect, setSystemTime, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstallConfig, SingleUserAccess } from "../src/config";
import {
  cancelInstallToken,
  confirmInstallToken,
  consumeEntryCode,
  currentInstallToken,
  INSTALL_COOKIE,
  INSTALL_HEADER,
  INSTALL_SETUP_REFUSAL,
  installRefusal,
  issueEntryCode,
  issueSession,
  newInstallToken,
  pendingInstallToken,
  SESSION_TTL_MS,
  sessionTtlMs,
  stageInstallToken,
} from "../src/install-token";

const HOST: SingleUserAccess = { thisMachineOnly: true, hosts: [] };
const CONTAINER: SingleUserAccess = { thisMachineOnly: false, hosts: [] };
const TOKEN = "a".repeat(32);
const root = mkdtempSync(join(tmpdir(), "install-token-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

/*
 * #629: the app's renewal is proved with a two-minute session, and only a development run may ask
 * for that. A release ignores the variable, and a typo cannot make a session shorter than a
 * request.
 */
test("a dev run can shorten the session, and a release cannot", () => {
  const previousDev = process.env.OPENBOT_DEV;
  const previousTtl = process.env.OPENBOT_SESSION_TTL_MS;
  try {
    process.env.OPENBOT_DEV = "true";
    process.env.OPENBOT_SESSION_TTL_MS = "120000";
    expect(sessionTtlMs()).toBe(120_000);
    process.env.OPENBOT_SESSION_TTL_MS = "1000";
    expect(sessionTtlMs()).toBe(SESSION_TTL_MS);
    delete process.env.OPENBOT_DEV;
    process.env.OPENBOT_SESSION_TTL_MS = "120000";
    expect(sessionTtlMs()).toBe(SESSION_TTL_MS);
  } finally {
    if (previousDev === undefined) delete process.env.OPENBOT_DEV;
    else process.env.OPENBOT_DEV = previousDev;
    if (previousTtl === undefined) delete process.env.OPENBOT_SESSION_TTL_MS;
    else process.env.OPENBOT_SESSION_TTL_MS = previousTtl;
  }
});

function fileWith(contents: string): InstallConfig {
  const file = join(root, `token-${Math.random().toString(16).slice(2)}`);
  writeFileSync(file, contents, { mode: 0o400 });
  return { file };
}

function request(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1:3010/api/me", { headers });
}

describe("the install secret", () => {
  test("no secret refuses everywhere unless the explicit dev script says so", () => {
    const previous = process.env.OPENBOT_DEV;
    delete process.env.OPENBOT_DEV;
    try {
      expect(installRefusal(HOST, undefined, request())).toBe(
        INSTALL_SETUP_REFUSAL,
      );
      expect(installRefusal(CONTAINER, undefined, request())).toBe(
        INSTALL_SETUP_REFUSAL,
      );
    } finally {
      if (previous === undefined) delete process.env.OPENBOT_DEV;
      else process.env.OPENBOT_DEV = previous;
    }

    process.env.OPENBOT_DEV = "true";
    try {
      // Only the explicit `bun run dev`, and only on this machine's loopback.
      expect(installRefusal(HOST, undefined, request())).toBeNull();
      expect(installRefusal(CONTAINER, undefined, request())).toBe(
        INSTALL_SETUP_REFUSAL,
      );
      expect(installRefusal(undefined, undefined, request())).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.OPENBOT_DEV;
      else process.env.OPENBOT_DEV = previous;
    }
  });

  test("the header is the app; a wrong or short secret is not", () => {
    const config = { token: TOKEN };
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: TOKEN })),
    ).toBeNull();
    expect(
      installRefusal(
        CONTAINER,
        config,
        request({ [INSTALL_HEADER]: `${TOKEN}x` }),
      ),
    ).toBe(INSTALL_SETUP_REFUSAL);
    expect(currentInstallToken({ token: "short" })).toBeNull();
  });

  test("a file is read on every check, and an unreadable or short file is no token", () => {
    const config = fileWith(`${TOKEN}\n`);
    expect(currentInstallToken(config)).toBe(TOKEN);
    chmodSync(config.file as string, 0o600);
    writeFileSync(config.file as string, `${TOKEN}-changed\n`, { mode: 0o400 });
    expect(currentInstallToken(config)).toBe(`${TOKEN}-changed`);
    rmSync(config.file as string);
    expect(installRefusal(CONTAINER, config, request())).toBe(
      INSTALL_SETUP_REFUSAL,
    );
  });

  test("an entry code is one use and its cookie is a signed session, not the token", () => {
    const code = issueEntryCode(TOKEN);
    const spent = consumeEntryCode(code.code, TOKEN);
    expect(spent).not.toBeNull();
    expect(spent?.session).not.toBe(TOKEN);
    expect(consumeEntryCode(code.code, TOKEN)).toBeNull();
    expect(
      installRefusal(
        CONTAINER,
        { token: TOKEN },
        request({ cookie: `${INSTALL_COOKIE}=${spent?.session}` }),
      ),
    ).toBeNull();
    expect(
      installRefusal(
        CONTAINER,
        { token: TOKEN },
        request({ cookie: `${INSTALL_COOKIE}=not-a-session` }),
      ),
    ).toBe(INSTALL_SETUP_REFUSAL);
  });

  /*
   * The cookie is a signed statement keyed from the install secret, so a restart verifies it with
   * no table; twelve hours is the whole lifetime, and the app's automatic re-entry is what covers
   * an expiry. A rotation ends every old one because the key changes.
   */
  test("a signed session survives a restart for twelve hours and dies on rotation", () => {
    const now = Date.now();
    try {
      setSystemTime(new Date(now));
      const session = issueSession(TOKEN);
      const cookie = `${INSTALL_COOKIE}=${session.value}`;
      expect(
        installRefusal(CONTAINER, { token: TOKEN }, request({ cookie })),
      ).toBeNull();

      setSystemTime(new Date(now + 11 * 60 * 60_000));
      expect(
        installRefusal(CONTAINER, { token: TOKEN }, request({ cookie })),
      ).toBeNull();

      setSystemTime(new Date(now + SESSION_TTL_MS + 1_000));
      expect(
        installRefusal(CONTAINER, { token: TOKEN }, request({ cookie })),
      ).toBe(INSTALL_SETUP_REFUSAL);

      setSystemTime(new Date(now + 60_000));
      expect(
        installRefusal(
          CONTAINER,
          { token: "b".repeat(32) },
          request({ cookie }),
        ),
      ).toBe(INSTALL_SETUP_REFUSAL);
    } finally {
      setSystemTime();
    }
  });

  test("a guessed code is not a code, and a code older than a minute is gone", () => {
    const issued = issueEntryCode(TOKEN);
    expect(consumeEntryCode("made-up", TOKEN)).toBeNull();
    expect(consumeEntryCode("", TOKEN)).toBeNull();

    const now = Date.now();
    try {
      setSystemTime(new Date(now + 60_001));
      expect(consumeEntryCode(issued.code, TOKEN)).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("a code belongs to the token that minted it, and a wrong token burns it", () => {
    const issued = issueEntryCode(TOKEN);
    const other = "c".repeat(32);
    expect(consumeEntryCode(issued.code, other)).toBeNull();
    // Spent on the attempt, so a wrong token cannot keep guessing at the same code.
    expect(consumeEntryCode(issued.code, TOKEN)).toBeNull();
  });

  test("a staged rotation accepts both secrets, and confirm ends the old one", () => {
    const config = fileWith(`${TOKEN}\n`);
    const oldCode = issueEntryCode(TOKEN);
    const oldSession = consumeEntryCode(oldCode.code, TOKEN)?.session;
    expect(oldSession).toBeDefined();

    const next = "d".repeat(32);
    expect(stageInstallToken(config, next)).toBe(next);
    expect(currentInstallToken(config)).toBe(TOKEN);
    expect(pendingInstallToken(config)).toBe(next);
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: TOKEN })),
    ).toBeNull();
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: next })),
    ).toBeNull();
    expect(
      installRefusal(
        CONTAINER,
        config,
        request({ cookie: `${INSTALL_COOKIE}=${oldSession}` }),
      ),
    ).toBeNull();

    const newCode = issueEntryCode(next);
    const newSession = consumeEntryCode(newCode.code, next)?.session;
    expect(newSession).toBeDefined();

    expect(confirmInstallToken(config)).toBe(next);
    expect(readFileSync(config.file as string, "utf8").trim()).toBe(next);
    expect(pendingInstallToken(config)).toBeNull();
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: TOKEN })),
    ).toBe(INSTALL_SETUP_REFUSAL);
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: next })),
    ).toBeNull();
    expect(
      installRefusal(
        CONTAINER,
        config,
        request({ cookie: `${INSTALL_COOKIE}=${oldSession}` }),
      ),
    ).toBe(INSTALL_SETUP_REFUSAL);
    expect(
      installRefusal(
        CONTAINER,
        config,
        request({ cookie: `${INSTALL_COOKIE}=${newSession}` }),
      ),
    ).toBeNull();
  });

  test("a staged rotation can be cancelled, and a crash can leave both sides working", () => {
    const config = fileWith(`${TOKEN}\n`);
    const next = "d".repeat(32);
    stageInstallToken(config, next);
    expect(cancelInstallToken(config)).toBe(true);
    expect(pendingInstallToken(config)).toBeNull();
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: next })),
    ).toBe(INSTALL_SETUP_REFUSAL);
    expect(
      installRefusal(CONTAINER, config, request({ [INSTALL_HEADER]: TOKEN })),
    ).toBeNull();

    // A new stage overwrites a leftover one, so a retry after a crash is safe.
    stageInstallToken(config, next);
    stageInstallToken(config, "e".repeat(32));
    expect(pendingInstallToken(config)).toBe("e".repeat(32));
  });

  test("a generated secret is fresh and long enough", () => {
    const one = newInstallToken();
    const two = newInstallToken();
    expect(one.length).toBeGreaterThanOrEqual(32);
    expect(one).not.toBe(two);
  });

  test("rotation without a file refuses rather than pretending it persisted", () => {
    expect(() => stageInstallToken({ token: TOKEN }, "e".repeat(32))).toThrow(
      /OPENBOT_INSTALL_TOKEN_FILE/,
    );
    expect(() => stageInstallToken({ token: TOKEN }, "short")).toThrow(
      /shorter/,
    );
    expect(() => stageInstallToken(fileWith(`${TOKEN}\n`), TOKEN)).toThrow(
      /differ/,
    );
  });
});
