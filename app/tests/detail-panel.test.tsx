import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { DetailPanel } from "@/components/layout/detail-panel";

class Observer implements ResizeObserver {
  static targets = new Map<Element, Observer>();
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    Observer.targets.set(target, this);
  }
  unobserve(target: Element) {
    Observer.targets.delete(target);
  }
  disconnect() {
    for (const [target, observer] of Observer.targets) {
      if (observer === this) Observer.targets.delete(target);
    }
  }
  resize(target: Element, width: number) {
    this.callback(
      [
        {
          target,
          contentRect: new DOMRect(0, 0, width, 640),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this,
    );
  }
}
let originalObserver: typeof ResizeObserver;
beforeAll(() => {
  GlobalRegistrator.register();
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = Observer;
});
afterEach(() => {
  cleanup();
  Observer.targets.clear();
});
afterAll(() => {
  globalThis.ResizeObserver = originalObserver;
  GlobalRegistrator.unregister();
});

async function resize(container: HTMLElement, width: number) {
  const target = container.firstElementChild;
  if (!target) throw new Error("Panel root missing");
  await act(async () => {
    Observer.targets.get(target)?.resize(target, width);
  });
}

test("narrow container overlays details without remounting the chat draft", async () => {
  let mounts = 0;
  function Chat() {
    useEffect(() => {
      mounts += 1;
    }, []);
    return <textarea aria-label="Draft" defaultValue="Keep this draft" />;
  }
  const view = render(
    <DetailPanel
      open
      title="Computer"
      onClose={() => {}}
      detail={<p>Browser preview</p>}
    >
      <Chat />
    </DetailPanel>,
  );
  await resize(view.container, 560);
  expect(await view.findByRole("dialog", { name: "Computer" })).toBeTruthy();
  const draft = view.getByDisplayValue("Keep this draft");
  await resize(view.container, 1000);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.getByText("Browser preview")).toBeTruthy();
  expect(view.getByDisplayValue("Keep this draft")).toBe(draft);
  await resize(view.container, 560);
  expect(await view.findByRole("dialog", { name: "Computer" })).toBeTruthy();
  expect(mounts).toBe(1);
});

test("the detail pane resizes with the keyboard, within its limits", async () => {
  const change = mock((_width: number) => {});
  const view = render(
    <DetailPanel
      detail={<p>Browser preview</p>}
      detailWidth={400}
      maxDetailWidth={720}
      minDetailWidth={320}
      onClose={() => {}}
      onDetailWidthChange={change}
      open
      resizeLabel="Resize computer"
      title="Computer"
    >
      <p>Chat</p>
    </DetailPanel>,
  );
  await resize(view.container, 1100);
  const handle = await view.findByRole("separator", {
    name: "Resize computer",
  });
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(change).toHaveBeenLastCalledWith(416);
  fireEvent.keyDown(handle, { key: "Home" });
  expect(change).toHaveBeenLastCalledWith(320);
  fireEvent.keyDown(handle, { key: "End" });
  expect(change).toHaveBeenLastCalledWith(720);
});

test("double-clicking the divider maximizes the pane and gives the old width back", async () => {
  // happy-dom lays nothing out, and the pane re-measures itself whenever its width changes. A
  // container wide enough for both columns keeps the inline pane (not the sheet) across the toggle.
  const rect = new DOMRect(0, 0, 1400, 640);
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () => rect;

  function Resizable() {
    const [width, setWidth] = useState(400);
    return (
      <DetailPanel
        detail={<p>Browser preview</p>}
        detailWidth={width}
        maxDetailWidth={720}
        minDetailWidth={320}
        onClose={() => {}}
        onDetailWidthChange={setWidth}
        open
        resizeLabel="Resize computer"
        title="Computer"
      >
        <p>Chat</p>
      </DetailPanel>
    );
  }

  try {
    const view = render(<Resizable />);
    await resize(view.container, 1400);
    const handle = await view.findByRole("separator", {
      name: "Resize computer",
    });
    expect(handle.getAttribute("aria-valuenow")).toBe("400");

    fireEvent.doubleClick(handle);
    await waitFor(() =>
      expect(
        view
          .getByRole("separator", { name: "Resize computer" })
          .getAttribute("aria-valuenow"),
      ).toBe("720"),
    );
    expect(
      view
        .getByRole("separator", { name: "Resize computer" })
        .getAttribute("data-maximized"),
    ).not.toBeNull();

    fireEvent.doubleClick(
      view.getByRole("separator", { name: "Resize computer" }),
    );
    await waitFor(() =>
      expect(
        view
          .getByRole("separator", { name: "Resize computer" })
          .getAttribute("aria-valuenow"),
      ).toBe("400"),
    );
    expect(
      view
        .getByRole("separator", { name: "Resize computer" })
        .getAttribute("data-maximized"),
    ).toBeNull();
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
  }
});

test("closing narrow details invokes the owner and unmounts detail work", async () => {
  let closed = 0;
  const props = {
    title: "Computer",
    onClose: () => {
      closed += 1;
    },
    detail: <p>Browser preview</p>,
    children: <p>Chat</p>,
  };
  const view = render(<DetailPanel {...props} open />);
  await resize(view.container, 380);
  expect(await view.findByRole("dialog", { name: "Computer" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Close" }));
  expect(closed).toBe(1);
  view.rerender(<DetailPanel {...props} open={false} />);
  await waitFor(() => expect(view.queryByText("Browser preview")).toBeNull());
});
