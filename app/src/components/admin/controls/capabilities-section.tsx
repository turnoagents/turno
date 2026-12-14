import {
  IconApps,
  IconBrandSlack,
  IconBrowser,
  IconChevronRight,
  IconCloud,
  IconDeviceDesktop,
  IconDeviceLaptop,
  IconHandStop,
  IconKey,
  IconRadar,
  IconRobot,
  IconSparkles,
  IconUsersGroup,
  IconWorld,
  type TablerIcon,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { setCapabilityMutationOptions } from "@/lib/enterprise/mutations";
import type {
  CapabilityKey,
  EnterpriseOverview,
} from "@/lib/enterprise/queries";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";

/**
 * Admin, Permissions: what people may do, for the whole organization, with the row that opens the
 * overrides for roles and directory groups. The section carries the words the page used to put in
 * its header, and the describe button sits under the card as the design draws it.
 */

/**
 * ONE ICON PER PERMISSION, from the icon sheet the design uses (`358-iris/folhas/
 * icones-antes-e-depois.png`): the three rows the design draws have their own, and every other
 * capability borrows the mark of what it governs rather than repeating a generic switch.
 */
const CAPABILITY_ICONS: Record<CapabilityKey, TablerIcon> = {
  useBots: IconRobot,
  cloudBrowser: IconBrowser,
  cloudNetwork: IconWorld,
  cloudComputer: IconCloud,
  localComputer: IconDeviceDesktop,
  customRules: IconHandStop,
  passwordManager: IconKey,
  slackTeams: IconBrandSlack,
  teamBots: IconUsersGroup,
  ownerApps: IconApps,
  isolatedComputers: IconDeviceLaptop,
  proactive: IconRadar,
};

export function CapabilitiesSection() {
  const { t } = useTranslation();
  const [overridesOpen, setOverridesOpen] = useState(false);
  return (
    <ControlsSection
      description={t(
        "Each switch applies to everybody. A role can override it, and a directory group can get a permission the organization has off. All changes appear in Audit.",
      )}
      title={t("Permissions")}
    >
      {({ data, setCapability, saving }) => {
        const overrideCount = data.capabilities.reduce(
          (count, capability) =>
            count +
            Object.keys(capability.roles).length +
            Object.keys(capability.groups).length,
          0,
        );
        return (
          <>
            <PageRows>
              {data.capabilities.map((capability) => {
                const effective = capability.organization ?? capability.default;
                const Icon = CAPABILITY_ICONS[capability.capability];
                return (
                  <div key={capability.capability}>
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <Icon />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{t(capability.title)}</ItemTitle>
                        <ItemDescription>
                          {effective
                            ? t(capability.description)
                            : t(
                                "Off for everybody, unless a role or group turns it on.",
                              )}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          aria-label={t(capability.title)}
                          checked={effective}
                          disabled={saving}
                          onCheckedChange={(checked) =>
                            setCapability(capability.capability, checked)
                          }
                        />
                      </ItemActions>
                    </Item>
                    <Separator />
                  </div>
                );
              })}
              <Item
                render={
                  <button
                    onClick={() => setOverridesOpen(true)}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconUsersGroup />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{t("Role and group overrides")}</ItemTitle>
                  <ItemDescription>
                    {overrideCount === 0
                      ? t("None. Everybody gets the switches above")
                      : t("{{count}} set", { count: overrideCount })}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
            {/*
              THE DESCRIBE BUTTON SITS UNDER THE CARD, as the design draws it: it opens the
              page where the words become changes, which is a different step from the switches.
            */}
            <Button
              className="mt-3"
              render={<Link to="/admin/permissions/describe" />}
              size="sm"
              variant="outline"
            >
              <IconSparkles />
              {t("Describe it in words")}
            </Button>
            <OverridesDialog
              data={data}
              onOpenChange={setOverridesOpen}
              open={overridesOpen}
            />
          </>
        );
      }}
    </ControlsSection>
  );
}

type Tri = "inherit" | "on" | "off";

function OverridesDialog({
  data,
  open,
  onOpenChange,
}: {
  data: EnterpriseOverview;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const scopes: { kind: "role" | "group"; id: string; label: string }[] = [
    { kind: "role", id: "admin", label: t("Admins") },
    { kind: "role", id: "user", label: t("Members") },
    ...data.groups.map((group) => ({
      kind: "group" as const,
      id: group,
      label: t("Group: {{group}}", { group }),
    })),
  ];
  const [scopeIndex, setScopeIndex] = useState(0);
  const scope = scopes[scopeIndex] ?? scopes[0];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Role and group overrides")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 space-y-4 overflow-y-auto">
          <Select
            onValueChange={(value) => setScopeIndex(Number(value))}
            value={String(scopeIndex)}
          >
            <SelectTrigger aria-label={t("Scope")}>
              <SelectValue>{scope?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {scopes.map((candidate, index) => (
                  <SelectItem
                    key={`${candidate.kind}:${candidate.id}`}
                    value={String(index)}
                  >
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {scope?.kind === "group"
              ? t(
                  "A group can only add. Grant gives its members the capability even when the organization has it off.",
                )
              : t(
                  "A role's setting replaces the organization switch for everybody with that role.",
                )}
          </p>
          {scope
            ? data.capabilities.map((capability) => {
                const stored =
                  scope.kind === "role"
                    ? capability.roles[scope.id as "admin" | "user"]
                    : capability.groups[scope.id];
                const value: Tri =
                  stored === undefined ? "inherit" : stored ? "on" : "off";
                return (
                  <div
                    className="flex items-center justify-between gap-4"
                    key={capability.capability}
                  >
                    <Label>{t(capability.title)}</Label>
                    <Select
                      onValueChange={(next) =>
                        setCapability.mutate({
                          scopeKind: scope.kind,
                          scopeId: scope.id,
                          capability: capability.capability,
                          allowed: next === "inherit" ? null : next === "on",
                        })
                      }
                      value={value}
                    >
                      <SelectTrigger
                        aria-label={t("{{capability}} for {{scope}}", {
                          capability: t(capability.title),
                          scope: scope.label,
                        })}
                        className="w-36"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="inherit">
                            {t("Inherit")}
                          </SelectItem>
                          <SelectItem value="on">
                            {scope.kind === "group" ? t("Grant") : t("On")}
                          </SelectItem>
                          {scope.kind === "role" ? (
                            <SelectItem value="off">{t("Off")}</SelectItem>
                          ) : null}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })
            : null}
          {setCapability.error ? (
            <p className="text-destructive text-sm" role="alert">
              {setCapability.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" type="button">
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
