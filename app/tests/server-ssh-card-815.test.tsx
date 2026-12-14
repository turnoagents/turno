import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import {
  HostApprovalCard,
  isServerSshApproval,
  serverSshAction,
} from "@/components/approvals/host-guard-card";
import { settleReactWork } from "./settle-react-work";

/*
 * #815: a command on one of the person's servers asks with the server card (Figma 510:194666).
 * The command is always open and whole, with its line count and Copy; root says what root means;
 * a changed host key turns the line red and the answer into "Accept the new key and run".
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** English: the key, with `{{x}}` filled from the options (the catalog keys are English). */
const t = ((key: string, options?: Record<string, unknown>) => {
  const text =
    typeof options?.defaultValue === "string" ? options.defaultValue : key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) =>
    String(options?.[name] ?? ""),
  );
}) as unknown as TFunction;

const command = [
  "apt-get update",
  "apt-get install -y nginx",
  "systemctl enable nginx",
  "systemctl start nginx",
  "ufw allow 80",
  "ufw allow 443",
  "nginx -t",
].join("\n");

const draw = (args: Record<string, unknown>, approve: () => void = () => {}) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HostApprovalCard
        action={serverSshAction(args, t)}
        onApprove={approve}
        onDecline={() => {}}
      />
    </QueryClientProvider>,
  );

test("only the SSH tool, with or without the mcp/ prefix, takes the server card", () => {
  expect(isServerSshApproval("servers/servers_run_ssh")).toBe(true);
  expect(isServerSshApproval("mcp/servers/servers_run_ssh")).toBe(true);
  expect(isServerSshApproval("servers/servers_list")).toBe(false);
  expect(isServerSshApproval("host/run_command")).toBe(false);
});

test("root on a known server: the Vault key, what root means, the whole command open, and Allow", async () => {
  let approved = 0;
  const view = draw(
    {
      host: "vps-hetzner",
      user: "root",
      port: 22,
      secretName: "VPS_SSH_KEY",
      command,
    },
    () => approved++,
  );
  await view.findByText("The agent wants to run a command on your server");
  expect(view.getByText("root@vps-hetzner:22")).toBeTruthy();
  expect(
    view.getByText(
      "Signs in with the SSH key VPS_SSH_KEY from the Vault. The agent never sees the key.",
    ),
  ).toBeTruthy();
  expect(view.getByText("Runs as root.")).toBeTruthy();
  expect(view.getByText("Full command · 7 lines")).toBeTruthy();
  // Open from the start, whole, and with no "See command" toggle.
  expect(view.container.querySelector("pre")?.textContent).toBe(command);
  expect(view.queryByText("See command")).toBeNull();
  expect(view.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(view.queryByText("Allow once")).toBeNull();
  expect(view.queryByText("Allow for this conversation")).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Allow" }));
  expect(approved).toBe(1);
});

test("a changed host key is red and asks to accept the new key", async () => {
  const view = draw({
    host: "vps-hetzner",
    user: "deploy",
    port: 2222,
    secretName: "VPS_SSH_KEY",
    command: "uptime",
    resetHostKey: true,
  });
  await view.findByText("deploy@vps-hetzner:2222");
  expect(
    view.getByText("This server's key changed since the last connection."),
  ).toBeTruthy();
  expect(view.getByText("Full command · 1 line")).toBeTruthy();
  expect(
    view.getByRole("button", { name: "Accept the new key and run" }),
  ).toBeTruthy();
  expect(
    view.container.querySelector(".bg-\\(--status-danger\\)"),
  ).toBeTruthy();
});
