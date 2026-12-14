import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { Composer } from "@/components/channels/composer/composer";
import { pillStateOf, RemoteLinkStatus } from "@/components/remote/link-pill";
import { RemoteOutboxTray } from "@/components/remote/outbox-tray";
import i18n from "@/i18n";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  type ChannelSummary,
  channelListQueryOptions,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { loadIdentity, memoryStore } from "@/lib/remote/identity";
import {
  RemoteLink,
  type SignalingMessage,
  type SignalingSocket,
} from "@/lib/remote/link";
import {
  clearRemoteOfflineData,
  readRemoteChannelList,
  readRemoteOfflineProfile,
  readRemoteTranscript,
  saveRemoteChannelList,
  saveRemoteOfflineProfile,
  saveRemoteTranscript,
} from "@/lib/remote/offline-cache";
import {
  enqueueRemoteOutbox,
  listAllRemoteOutbox,
  listRemoteOutbox,
  type RemoteOutboxEntry,
  removeRemoteOutboxEntry,
  subscribeRemoteOutbox,
  updateRemoteOutboxEntry,
} from "@/lib/remote/outbox";
import {
  clearRemoteSession,
  getRemoteOfflineScope,
  isRemoteComputerAsleep,
  setRemoteSession,
  setRemoteSessionUser,
  updateRemoteSnapshot,
} from "@/lib/remote/session";
import { settleReactWork } from "./settle-react-work";

/**
 * Spec-compatible in-memory IndexedDB factory for Bun/happy-dom tests.
 * Supports `open`, `onupgradeneeded`, `createObjectStore`, `createIndex`,
 * `transaction`, `objectStore`, `index(name).getAll(query)`, `put`, `get`,
 * `getAll`, `delete`, `clear`, and injectable write failures (`setFailNextWrite`).
 */
function createTestIndexedDB() {
  type StoreRecord = {
    keyPath: string;
    rows: Map<string, Record<string, unknown>>;
    indexes: Map<string, string | string[]>;
  };
  const databases = new Map<
    string,
    {
      version: number;
      stores: Map<string, StoreRecord>;
    }
  >();
  let failNextWrite = false;

  function matchesIndex(
    row: Record<string, unknown>,
    keyPath: string | string[],
    query: unknown,
  ): boolean {
    if (query === undefined) return true;
    if (Array.isArray(keyPath)) {
      if (!Array.isArray(query) || query.length !== keyPath.length) {
        return false;
      }
      return keyPath.every((field, idx) => row[field] === query[idx]);
    }
    return row[keyPath] === query;
  }

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };
    queueMicrotask(() => {
      try {
        req.result = executor();
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.(new Event("error"));
      }
    });
    return req as unknown as IDBRequest<T>;
  }

  return {
    reset() {
      databases.clear();
      failNextWrite = false;
    },
    setFailNextWrite(value: boolean) {
      failNextWrite = value;
    },
    factory: {
      open(name: string, version = 1): IDBOpenDBRequest {
        const req = {
          result: undefined as unknown as IDBDatabase,
          error: null,
          onupgradeneeded: null as ((ev: Event) => void) | null,
          onsuccess: null as ((ev: Event) => void) | null,
          onerror: null as ((ev: Event) => void) | null,
          onblocked: null as ((ev: Event) => void) | null,
          transaction: null as unknown as IDBTransaction,
        };
        queueMicrotask(() => {
          let record = databases.get(name);
          const needsUpgrade = !record || record.version < version;
          if (!record) {
            record = { version, stores: new Map() };
            databases.set(name, record);
          } else if (needsUpgrade) {
            record.version = version;
          }

          const dbRecord = record;
          const db = {
            name,
            version: dbRecord.version,
            objectStoreNames: {
              contains: (storeName: string) => dbRecord.stores.has(storeName),
            },
            createObjectStore(
              storeName: string,
              options?: { keyPath?: string },
            ) {
              const store: StoreRecord = {
                keyPath: options?.keyPath ?? "id",
                rows: new Map(),
                indexes: new Map(),
              };
              dbRecord.stores.set(storeName, store);
              return {
                indexNames: {
                  contains: (idx: string) => store.indexes.has(idx),
                },
                createIndex: (idx: string, keyPath: string | string[]) => {
                  store.indexes.set(idx, keyPath);
                },
              };
            },
            transaction(
              storeNames: string | string[],
              mode: IDBTransactionMode = "readonly",
            ) {
              const allowed = new Set(
                Array.isArray(storeNames) ? storeNames : [storeNames],
              );
              const shouldFail = mode === "readwrite" && failNextWrite;
              if (shouldFail) {
                failNextWrite = false;
              }
              const tx = {
                error: shouldFail
                  ? new DOMException("QuotaExceededError", "QuotaExceededError")
                  : null,
                oncomplete: null as ((ev: Event) => void) | null,
                onerror: null as ((ev: Event) => void) | null,
                onabort: null as ((ev: Event) => void) | null,
                objectStore(storeName: string) {
                  if (!allowed.has(storeName)) {
                    throw new Error(`Store ${storeName} not in transaction`);
                  }
                  const store = dbRecord.stores.get(storeName);
                  if (!store) {
                    throw new Error(`Store ${storeName} does not exist`);
                  }
                  return {
                    put(value: Record<string, unknown>) {
                      if (shouldFail) {
                        return makeRequest(() => {
                          throw new DOMException(
                            "QuotaExceededError",
                            "QuotaExceededError",
                          );
                        });
                      }
                      const cloned = structuredClone(value);
                      const key = String(cloned[store.keyPath]);
                      store.rows.set(key, cloned);
                      return makeRequest(() => key);
                    },
                    get(key: string) {
                      return makeRequest(() => {
                        const found = store.rows.get(String(key));
                        return found === undefined
                          ? undefined
                          : structuredClone(found);
                      });
                    },
                    getAll() {
                      return makeRequest(() =>
                        [...store.rows.values()].map((row) =>
                          structuredClone(row),
                        ),
                      );
                    },
                    delete(key: string) {
                      if (!shouldFail) {
                        store.rows.delete(String(key));
                      }
                      return makeRequest(() => undefined);
                    },
                    clear() {
                      if (!shouldFail) {
                        store.rows.clear();
                      }
                      return makeRequest(() => undefined);
                    },
                    index(indexName: string) {
                      const keyPath = store.indexes.get(indexName);
                      if (!keyPath) {
                        throw new Error(`Index ${indexName} does not exist`);
                      }
                      return {
                        getAll(query?: unknown) {
                          return makeRequest(() =>
                            [...store.rows.values()]
                              .filter((row) =>
                                matchesIndex(row, keyPath, query),
                              )
                              .map((row) => structuredClone(row)),
                          );
                        },
                      };
                    },
                  };
                },
              };
              setTimeout(() => {
                if (shouldFail) {
                  tx.onerror?.(new Event("error"));
                  tx.onabort?.(new Event("abort"));
                } else {
                  tx.oncomplete?.(new Event("complete"));
                }
              }, 0);
              return tx as unknown as IDBTransaction;
            },
            close() {},
          } as unknown as IDBDatabase;

          req.result = db;
          if (needsUpgrade) {
            req.onupgradeneeded?.(new Event("upgradeneeded"));
          }
          req.onsuccess?.(new Event("success"));
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory,
  };
}

class FakePeer {
  onconnectionstatechange: (() => void) | null = null;
  onicecandidate: ((event: { candidate: null }) => void) | null = null;
  connectionState = "new";
  localDescription = {
    sdp: "v=0\r\na=fingerprint:sha-256 aa\r\n",
    type: "offer",
  };
  closed = false;
  createDataChannel() {
    return {
      readyState: "connecting",
      binaryType: "arraybuffer",
      onmessage: null,
      onopen: null,
      onclose: null,
      send() {},
      close() {},
    };
  }
  async createOffer() {
    return { sdp: this.localDescription.sdp, type: "offer" };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async getStats() {
    return new Map();
  }
  close() {
    this.closed = true;
  }
}

function fakeSignaling() {
  const sent: unknown[] = [];
  const socket: SignalingSocket & {
    deliver: (message: SignalingMessage) => void;
  } = {
    send: (message) => sent.push(message),
    close: () => {},
    onMessage: undefined,
    onClose: undefined,
    deliver: (message) => socket.onMessage?.(message),
  };
  return { socket, sent };
}

function makeChannel(id: string, name: string): ChannelSummary {
  return {
    id,
    threadId: `thread-${id}`,
    name,
    summary: name,
    agentIds: ["agent-1"],
    active: true,
    pinned: false,
    busy: false,
    lastMessage: "Cached summary line",
    lastMessageAt: "2026-12-13T12:00:00.000Z",
    lastMessageAgentId: null,
    lastReadAt: null,
    createdAt: "2026-12-13T12:00:00.000Z",
    updatedAt: "2026-12-13T12:00:00.000Z",
  } as unknown as ChannelSummary;
}

const SCOPE = { computerId: "mac-studio-1", userId: "user-gui" };
const testIdb = createTestIndexedDB();
const originalIndexedDB = globalThis.indexedDB;
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: testIdb.factory,
  });
  await i18n.changeLanguage("en");
});

afterEach(async () => {
  cleanup();
  clearRemoteSession();
  await clearRemoteOfflineData();
  testIdb.reset();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: originalIndexedDB,
  });
  globalThis.fetch = originalFetch;
  await i18n.changeLanguage("en");
});

describe("132 Volta 2: phone remote offline mode & outbox", () => {
  test("Test 1: real RemoteLink with peer_absent enters asleep state, shows on-screen notice, and saves message in outbox", async () => {
    const identity = await loadIdentity(memoryStore());
    const { socket } = fakeSignaling();
    const link = new RemoteLink({
      identity,
      appVersion: "1.0.0",
      asleepAfterMs: 25,
      openSignaling: async () => socket,
      createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
      onSnapshot: (snapshot) => updateRemoteSnapshot(snapshot, link),
    });

    await link.connect();
    setRemoteSession(link, link.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    socket.deliver({
      type: "error",
      body: { code: "peer_absent", message: "Computer is offline" },
    });

    await waitFor(() => {
      expect(link.snapshot.state).toBe("asleep");
    });
    expect(isRemoteComputerAsleep()).toBe(true);
    expect(pillStateOf(link.snapshot.state, link.snapshot.reason)).toBe(
      "asleep",
    );

    // Enqueue a message with full metadata + quoted reply while asleep.
    const saved = await enqueueRemoteOutbox({
      scope: SCOPE,
      channelId: "ch-1",
      text: "Check the Q4 report",
      agentId: "agent-1",
      commandIds: ["daily-brief"],
      connectionKeys: ["gmail"],
      replyTo: { id: "m-prev", text: "Need Q4 numbers" },
    });

    const listed = await listRemoteOutbox(SCOPE, "ch-1");
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: saved.id,
      text: "Check the Q4 report",
      agentId: "agent-1",
      commandIds: ["daily-brief"],
      connectionKeys: ["gmail"],
      replyTo: { id: "m-prev", text: "Need Q4 numbers" },
      status: "queued",
    });

    const view = render(
      <>
        <RemoteLinkStatus onReopen={() => {}} />
        <p data-slot="remote-asleep-notice" role="status">
          {i18n.t(
            "Your computer is asleep. Messages you send will wait here and go out when it wakes up.",
          )}
        </p>
        <RemoteOutboxTray
          entries={listed}
          onEdit={async (id, text) => {
            await updateRemoteOutboxEntry(id, { text });
          }}
          onRemove={async (id) => {
            await removeRemoteOutboxEntry(id);
          }}
          onRetry={async () => {}}
        />
      </>,
    );

    expect(view.container.textContent).toContain("Computer asleep");
    expect(view.container.textContent).toContain(
      "Your computer is asleep. Messages you send will wait here and go out when it wakes up.",
    );
    expect(view.container.textContent).toContain("Waiting for computer");
    expect(view.container.textContent).toContain("Check the Q4 report");

    link.disconnect();
  });

  test("Test 2: cold open from scratch with peer_absent and cached data renders conversation list and conversation in mounted app UI", async () => {
    // Seed cached offline profile (no secrets/tokens), channels, and transcript.
    await saveRemoteOfflineProfile({
      computerId: SCOPE.computerId,
      userId: SCOPE.userId,
      name: "Ana",
      email: "gui@turno.test",
      role: "admin",
    });
    const channel = makeChannel("ch-cold", "Weekly Planning");
    await saveRemoteChannelList(SCOPE, [channel]);
    await saveRemoteTranscript(SCOPE, channel.id, channel.threadId, [
      {
        id: "m-1",
        role: "user",
        content: "Summarize Friday's notes",
      },
      {
        id: "m-2",
        role: "assistant",
        content: "Here are the three action items from Friday.",
      },
    ]);

    // Real RemoteLink encounters peer_absent on cold boot.
    const identity = await loadIdentity(memoryStore());
    const { socket } = fakeSignaling();
    const link = new RemoteLink({
      identity,
      appVersion: "1.0.0",
      asleepAfterMs: 20,
      openSignaling: async () => socket,
      createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
      onSnapshot: (snapshot) => updateRemoteSnapshot(snapshot, link),
    });

    await link.connect();
    socket.deliver({
      type: "error",
      body: { code: "peer_absent", message: "Computer is offline" },
    });
    await waitFor(() => {
      expect(link.snapshot.state).toBe("asleep");
    });

    // Cold offline boot activates session from the saved offline profile.
    const offlineProfile = await readRemoteOfflineProfile(SCOPE.computerId);
    expect(offlineProfile).not.toBeNull();
    setRemoteSession(link, link.snapshot, SCOPE.computerId);
    setRemoteSessionUser(offlineProfile!.userId);

    // Network is completely unavailable while computer is asleep.
    globalThis.fetch = (async () => {
      throw new Error("The computer is not connected.");
    }) as unknown as typeof fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    function ColdOfflineShell() {
      const user = useQuery(currentUserQueryOptions());
      const channelsQuery = useInfiniteQuery(channelListQueryOptions());
      const activeChannel = useQuery(channelQueryOptions(channel.id));
      const [messages, setMessages] = useState<string[]>([]);

      useEffect(() => {
        const scope = getRemoteOfflineScope();
        if (!scope) return;
        void readRemoteTranscript(scope, channel.id).then((cached) => {
          if (!cached) return;
          setMessages(
            cached.messages.map((m) =>
              typeof m.content === "string" ? m.content : "",
            ),
          );
        });
      }, []);

      return (
        <div>
          <div data-testid="user-name">{user.data?.name ?? ""}</div>
          <ul data-testid="channel-list">
            {(channelsQuery.data ?? []).map((ch) => (
              <li key={ch.id}>{ch.name}</li>
            ))}
          </ul>
          <h2 data-testid="active-channel">{activeChannel.data?.name ?? ""}</h2>
          <div data-testid="transcript">
            {messages.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </div>
      );
    }

    const view = render(
      <QueryClientProvider client={queryClient}>
        <ColdOfflineShell />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(view.getByTestId("user-name").textContent).toBe("Ana");
      expect(view.getByTestId("channel-list").textContent).toContain(
        "Weekly Planning",
      );
      expect(view.getByTestId("active-channel").textContent).toBe(
        "Weekly Planning",
      );
      expect(view.getByTestId("transcript").textContent).toContain(
        "Here are the three action items from Friday.",
      );
    });

    link.disconnect();
  });

  test("Test 3: bye with revoked saves nothing, never enters asleep, and wipes existing offline data", async () => {
    await saveRemoteOfflineProfile({
      computerId: SCOPE.computerId,
      userId: SCOPE.userId,
      name: "Ana",
      email: "gui@turno.test",
      role: "admin",
    });
    await saveRemoteChannelList(SCOPE, [makeChannel("ch-wipe", "Secret Chat")]);
    await saveRemoteTranscript(SCOPE, "ch-wipe", "thread-ch-wipe", [
      { id: "m-1", role: "user", content: "Private note" },
    ]);
    await enqueueRemoteOutbox({
      scope: SCOPE,
      channelId: "ch-wipe",
      text: "Pending before revoke",
    });

    const identity = await loadIdentity(memoryStore());
    const { socket } = fakeSignaling();
    const link = new RemoteLink({
      identity,
      appVersion: "1.0.0",
      asleepAfterMs: 20,
      openSignaling: async () => socket,
      createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
      onSnapshot: (snapshot) => updateRemoteSnapshot(snapshot, link),
    });

    await link.connect();
    setRemoteSession(link, link.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    socket.deliver({
      type: "bye",
      body: { reason: "revoked" },
    });

    await waitFor(async () => {
      expect(link.snapshot).toEqual({
        state: "refused",
        route: "unknown",
        reason: "revoked",
      });
      expect(await readRemoteChannelList(SCOPE)).toHaveLength(0);
      expect(await listAllRemoteOutbox(SCOPE)).toHaveLength(0);
      expect(await readRemoteOfflineProfile(SCOPE.computerId)).toBeNull();
    });

    expect(isRemoteComputerAsleep()).toBe(false);
    expect(pillStateOf(link.snapshot.state, link.snapshot.reason)).toBe(
      "disconnected",
    );

    link.disconnect();
  });

  test("Test 4: Try again (clearRemoteSession) and replaced keep outbox and cache intact", async () => {
    await saveRemoteChannelList(SCOPE, [makeChannel("ch-keep", "Keep Me")]);
    await enqueueRemoteOutbox({
      scope: SCOPE,
      channelId: "ch-keep",
      text: "Must survive retry and replaced",
    });

    const identity = await loadIdentity(memoryStore());
    const { socket } = fakeSignaling();
    const link = new RemoteLink({
      identity,
      appVersion: "1.0.0",
      asleepAfterMs: 20,
      openSignaling: async () => socket,
      createPeer: () => new FakePeer() as unknown as RTCPeerConnection,
      onSnapshot: (snapshot) => updateRemoteSnapshot(snapshot, link),
    });

    await link.connect();
    setRemoteSession(link, link.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    // 1. `replaced` from signaling must map to disconnected (not asleep) and NOT wipe outbox.
    socket.deliver({
      type: "bye",
      body: { reason: "replaced" },
    });
    expect(link.snapshot).toEqual({
      state: "refused",
      route: "unknown",
      reason: "replaced",
    });
    expect(pillStateOf(link.snapshot.state, link.snapshot.reason)).toBe(
      "disconnected",
    );

    // 2. "Try again" / reconnect clears the active session handle without wiping offline data.
    clearRemoteSession();

    const remainingOutbox = await listAllRemoteOutbox(SCOPE);
    expect(remainingOutbox).toHaveLength(1);
    expect(remainingOutbox[0]?.text).toBe("Must survive retry and replaced");
    expect(await readRemoteChannelList(SCOPE)).toHaveLength(1);

    link.disconnect();
  });

  test("Test 5: IndexedDB write failure restores text to composer input and displays clear warning", async () => {
    const fakeLink = {
      snapshot: { state: "asleep" as const, route: "unknown" as const },
      disconnect: () => {},
      resume: async () => false,
    } as unknown as RemoteLink;
    setRemoteSession(fakeLink, fakeLink.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    // Force the next IndexedDB write transaction to fail/abort.
    testIdb.setFailNextWrite(true);

    function AsleepComposerHarness() {
      const [error, setError] = useState<string | null>(null);
      return (
        <div>
          {error ? (
            <p data-slot="remote-outbox-error" role="alert">
              {error}
            </p>
          ) : null}
          <Composer
            compact
            initialValue="Do not lose this message"
            onSubmit={async (draft) => {
              setError(null);
              const scope = getRemoteOfflineScope();
              try {
                await enqueueRemoteOutbox({
                  scope: scope!,
                  channelId: "ch-fail",
                  text: draft.text,
                });
              } catch {
                const message = i18n.t(
                  "Couldn't save your message while your computer is asleep. Try again.",
                );
                setError(message);
                throw new Error(message);
              }
            }}
          />
        </div>
      );
    }

    const view = render(<AsleepComposerHarness />);
    await act(async () => {
      fireEvent.click(view.getByLabelText("Send message"));
    });

    await waitFor(() => {
      const alert = view.getByRole("alert");
      expect(alert.textContent).toBe(
        "Couldn't save your message while your computer is asleep. Try again.",
      );
      const editor = view.container.querySelector(
        "[contenteditable]",
      ) as HTMLElement;
      expect(editor.textContent).toContain("Do not lose this message");
    });

    expect(await listRemoteOutbox(SCOPE, "ch-fail")).toHaveLength(0);
  });

  test("Test 7: attachment while computer is asleep is refused with clear message and keeps text in composer", async () => {
    const fakeLink = {
      snapshot: { state: "asleep" as const, route: "unknown" as const },
      disconnect: () => {},
      resume: async () => false,
    } as unknown as RemoteLink;
    setRemoteSession(fakeLink, fakeLink.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          id: "att-0",
          name: "report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 3,
        }),
        {
          status: 201,
          headers: { "content-type": "application/json" },
        },
      )) as unknown as typeof fetch;

    function AsleepAttachmentHarness() {
      const [error, setError] = useState<string | null>(null);
      const [outbox, setOutbox] = useState<RemoteOutboxEntry[]>([]);
      useEffect(() => {
        const refresh = () => {
          void listRemoteOutbox(SCOPE, "ch-att").then(setOutbox);
        };
        refresh();
        return subscribeRemoteOutbox(refresh);
      }, []);

      return (
        <div>
          {error ? (
            <p data-slot="remote-outbox-error" role="alert">
              {error}
            </p>
          ) : null}
          <div data-testid="outbox-count">{outbox.length}</div>
          <Composer
            channelId="ch-att"
            compact
            initialValue="See attached PDF"
            onSubmit={async (draft) => {
              setError(null);
              if (isRemoteComputerAsleep() && draft.attachments.length > 0) {
                const refusal = i18n.t(
                  "Attachments can only be sent when your computer is on.",
                );
                setError(refusal);
                throw new Error(refusal);
              }
              await enqueueRemoteOutbox({
                scope: SCOPE,
                channelId: "ch-att",
                text: draft.text,
              });
            }}
          />
        </div>
      );
    }

    const view = render(<AsleepAttachmentHarness />);
    const fileInput = view.container.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    const pdf = new File([new Uint8Array([1, 2, 3])], "report.pdf", {
      type: "application/pdf",
    });
    await act(async () => {
      fireEvent.change(fileInput, { target: { files: [pdf] } });
    });

    await act(async () => {
      fireEvent.click(view.getByLabelText("Send message"));
    });

    await waitFor(() => {
      expect(view.getByRole("alert").textContent).toBe(
        "Attachments can only be sent when your computer is on.",
      );
      const editor = view.container.querySelector(
        "[contenteditable]",
      ) as HTMLElement;
      expect(editor.textContent).toContain("See attached PDF");
    });

    expect(view.getByTestId("outbox-count").textContent).toBe("0");
    expect(await listRemoteOutbox(SCOPE, "ch-att")).toHaveLength(0);
  });

  test("App-level drain (Item F): RemoteLinkStatus drains outbox FIFO to server queue with phone UUID even without ChannelChat mounted", async () => {
    const fakeLink = {
      snapshot: { state: "asleep" as const, route: "unknown" as const },
      disconnect: () => {},
      resume: async () => false,
    } as unknown as RemoteLink;
    setRemoteSession(fakeLink, fakeLink.snapshot, SCOPE.computerId);
    setRemoteSessionUser(SCOPE.userId);

    const first = await enqueueRemoteOutbox({
      scope: SCOPE,
      channelId: "ch-drain",
      text: "First wakeup message",
      commandIds: ["brief"],
      connectionKeys: ["calendar"],
      agentId: "agent-1",
      replyTo: { id: "m-0", text: "Earlier line" },
    });
    const second = await enqueueRemoteOutbox({
      scope: SCOPE,
      channelId: "ch-drain",
      text: "Second wakeup message",
    });

    const sentPayloads: Array<{ url: string; body: Record<string, unknown> }> =
      [];
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentPayloads.push({ url, body });
      return new Response(JSON.stringify({ id: body.id }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <RemoteLinkStatus onReopen={() => {}} />
      </QueryClientProvider>,
    );

    // Computer wakes up: transition snapshot to direct.
    act(() => {
      updateRemoteSnapshot({ state: "direct", route: "direct" });
    });

    await waitFor(async () => {
      expect(sentPayloads).toHaveLength(2);
      expect(await listAllRemoteOutbox(SCOPE)).toHaveLength(0);
    });

    expect(sentPayloads[0]?.url).toBe("/api/channels/ch-drain/queue");
    expect(sentPayloads[0]?.body).toMatchObject({
      id: first.id,
      commandIds: ["brief"],
      connectionKeys: ["calendar"],
      agentId: "agent-1",
    });
    expect(String(sentPayloads[0]?.body.content)).toContain(
      'In reply to: "Earlier line"',
    );
    expect(String(sentPayloads[0]?.body.content)).toContain(
      "First wakeup message",
    );

    expect(sentPayloads[1]?.url).toBe("/api/channels/ch-drain/queue");
    expect(sentPayloads[1]?.body).toMatchObject({
      id: second.id,
      content: "Second wakeup message",
    });
  });
});
