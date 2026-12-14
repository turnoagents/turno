/**
 * WHICH COMPONENT RE-RENDERED, COMMIT BY COMMIT (#671).
 *
 * `Profiler` measures a commit as a whole; it cannot say whether the block a chunk did not touch
 * redrew anyway. That attribution is the one the React DevTools read: the renderer calls a global
 * hook at the end of every commit, and a fiber carries React's `PerformedWork` flag when its
 * component ran. Walking the tree once per commit therefore names the components that rendered.
 *
 * The flag is only written by a build made for profiling, which is why this file is loaded by a
 * bundle built for profiling (`PERF_PROFILER=1`) and never by the measured one: in the ordinary
 * production build React does not spend the bit, and counting from it would only mislead.
 *
 * Imported first by `transcript-perf.fixture.tsx`, so the hook exists before `react-dom` is
 * evaluated — the renderer looks for it once, while it is being imported.
 */

declare const __PERF_HOOK__: boolean;

export type RenderCommit = {
  /** Absolute `performance.now()`, so the fixture can line it up with its own phases. */
  at: number;
  /** Components whose fiber ran in this commit, and how many fibers of each. */
  components: Record<string, number>;
};

/** React's `PerformedWork`: set on a fiber whose component ran in this commit. */
const PERFORMED_WORK = 0b1;

let commits: RenderCommit[] = [];
let installed = false;

/** The name a fiber shows: through `memo`, `forwardRef` and `lazy`, down to the function. */
function nameOf(type: unknown): string | null {
  let current: unknown = type;
  for (let depth = 0; current !== null && depth < 4; depth += 1) {
    if (typeof current === "string") return current;
    if (typeof current === "function") {
      const named = current as { displayName?: string; name?: string };
      return named.displayName || named.name || null;
    }
    if (typeof current !== "object") return null;
    const wrapper = current as {
      displayName?: string;
      type?: unknown;
      render?: unknown;
    };
    if (typeof wrapper.displayName === "string" && wrapper.displayName)
      return wrapper.displayName;
    current = wrapper.type ?? wrapper.render ?? null;
  }
  return null;
}

type Fiber = {
  type: unknown;
  elementType: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
};

/** Depth first through the committed tree, siblings included, without recursion. */
function walk(from: Fiber | null, visit: (fiber: Fiber) => void) {
  const stack: Fiber[] = [];
  let node = from;
  while (node || stack.length > 0) {
    if (!node) {
      node = stack.pop() ?? null;
      continue;
    }
    visit(node);
    if (node.sibling) stack.push(node.sibling);
    node = node.child;
  }
}

function record(root: { current: Fiber } | null) {
  if (!root?.current) return;
  const components: Record<string, number> = {};
  walk(root.current, (fiber) => {
    if ((fiber.flags & PERFORMED_WORK) === 0) return;
    const name = nameOf(fiber.type) ?? nameOf(fiber.elementType);
    if (!name) return;
    components[name] = (components[name] ?? 0) + 1;
  });
  commits.push({ at: performance.now(), components });
}

function install(): boolean {
  if (installed) return true;
  if (typeof globalThis === "undefined") return false;
  const renderers = new Map<number, unknown>();
  let nextId = 1;
  const hook = {
    supportsFiber: true,
    supportsFlight: true,
    hasUnsupportedRendererAttached: false,
    renderers,
    rendererInterfaces: new Map<number, unknown>(),
    listeners: new Map<string, unknown>(),
    inject(renderer: unknown) {
      const id = nextId;
      nextId += 1;
      renderers.set(id, renderer);
      return id;
    },
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_rendererId: number, root: { current: Fiber } | null) {
      record(root);
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    setStrictMode() {},
    checkDependencies() {},
  };
  Object.defineProperty(globalThis, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
    value: hook,
    configurable: true,
    writable: true,
  });
  installed = true;
  return true;
}

/** Every commit recorded since the last reset. */
export function renderCommits(): RenderCommit[] {
  return commits;
}

/** A run starts here: the commits of the previous run are not this one's. */
export function resetRenderCommits() {
  commits = [];
}

/** Whether the profiler actually hooked a renderer, so the numbers mean something. */
export function renderCounterReady(): boolean {
  return installed;
}

if (typeof __PERF_HOOK__ !== "undefined" && __PERF_HOOK__) install();
