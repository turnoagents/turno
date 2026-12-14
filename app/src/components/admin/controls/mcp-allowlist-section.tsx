import { IconKey, IconPlug } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { ControlsSection } from "./controls-section";

/** Admin, Plugins: the allowlist of MCP servers Bots may call tools on. */
export function McpAllowlistSection() {
  const { t } = useTranslation();
  return (
    <ControlsSection
      description={t(
        "Appears here because it is a security rule, not a connection. With the allowlist on, agents can only call tools on the MCP servers approved here. Calls to any other server are refused.",
      )}
      title={t("Approved MCP servers")}
    >
      {({ data, setSetting, saving }) => {
        const { mcpAllowlist } = data.settings;
        return (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconPlug />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Only approved servers")}</ItemTitle>
                <ItemDescription>
                  {mcpAllowlist.enabled
                    ? t("{{count}} approved", {
                        count: mcpAllowlist.servers.length,
                      })
                    : t(
                        "Off. Agents can use any registered server they have access to.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t("Only approved MCP servers")}
                  checked={mcpAllowlist.enabled}
                  disabled={saving}
                  onCheckedChange={(enabled) =>
                    setSetting("mcpAllowlist", { ...mcpAllowlist, enabled })
                  }
                />
              </ItemActions>
            </Item>
            {data.mcpServers.map((server) => (
              <div key={server.id}>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{server.title}</ItemTitle>
                    <ItemDescription>
                      {server.url.startsWith("builtin://")
                        ? t("Built in")
                        : server.url}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-label={t("Approve {{title}}", {
                        title: server.title,
                      })}
                      checked={mcpAllowlist.servers.includes(server.id)}
                      disabled={saving}
                      onCheckedChange={(checked) =>
                        setSetting("mcpAllowlist", {
                          ...mcpAllowlist,
                          servers: checked
                            ? [...mcpAllowlist.servers, server.id]
                            : mcpAllowlist.servers.filter(
                                (id) => id !== server.id,
                              ),
                        })
                      }
                    />
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}
