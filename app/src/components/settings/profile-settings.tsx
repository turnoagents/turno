import {
  IconLayoutSidebar,
  IconLock,
  IconMoon,
  IconNotes,
  IconSparkles,
  IconUserCircle,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { CheckInsSection } from "@/components/settings/check-ins";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import { LanguageRow } from "@/components/settings/language";
import { PasswordForm } from "@/components/settings/password";
import { ProfileNameForm } from "@/components/settings/profile";
import { SettingsPage } from "@/components/settings/settings-page";
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@/components/settings/settings-template";
import { UpdateRoutingSection } from "@/components/settings/update-routing";
import { WebPushSection } from "@/components/settings/web-push";
import { useTheme } from "@/components/theme-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { firstStepsEntry } from "@/lib/first-run/first-steps";
import {
  COMPACT_NAV_HOTKEY,
  formatHotkey,
  HOTKEYS,
  isMacPlatform,
} from "@/lib/hotkeys/hotkeys";
import { useCompactNavigation } from "@/lib/layout/compact-navigation";
import { saveInstructionsMutationOptions } from "@/lib/settings/mutations";
import {
  INSTRUCTIONS_LIMIT,
  instructionsQueryOptions,
} from "@/lib/settings/queries";
import {
  isThemePreference,
  THEME_LABELS,
  THEME_PREFERENCES,
} from "@/lib/theme";
import { queryClient } from "@/query-client";

const STANDING_INSTRUCTIONS_DESCRIPTION =
  "Applies to every agent in every conversation. An agent's role says what it does. This says how you want it done, like your writing style.";

/**
 * Profile (/settings/profile) — fully rebuilt in the new Settings template (#845, CEO 14/12)
 * using SettingsSection, SettingsCard and SettingsRow, keeping all existing profile queries and
 * mutations intact.
 */
export function ProfileSettings() {
  const { t } = useTranslation();
  const me = useQuery(currentUserQueryOptions());
  const providers = useQuery(authProvidersQueryOptions());
  const instructions = useQuery(instructionsQueryOptions());
  const firstSteps = firstStepsEntry(me.data?.onboarding);

  const [nameOpen, setNameOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);

  const name = me.data && !me.data.needsName ? (me.data.name ?? "") : "";
  const writtenInstructions = instructions.data?.trim();

  return (
    <SettingsPage pageId="profile" title={t("Profile")}>
      <SettingsSection id="perfil" title={t("About you")}>
        <SettingsCard>
          <SettingsRow
            action={
              <Button
                className="h-[30px] rounded-[8px] text-[13px] font-medium"
                onClick={() => setNameOpen(true)}
                size="sm"
                type="button"
                variant="secondary"
              >
                {t("Edit")}
              </Button>
            }
            description={name || t("Not set yet.")}
            icon={<IconUserCircle />}
            title={t("Name")}
          />
          {providers.data?.passwordAuth === true ? (
            <SettingsRow
              action={
                <Button
                  className="h-[30px] rounded-[8px] text-[13px] font-medium"
                  onClick={() => {
                    setPasswordChanged(false);
                    setPasswordOpen(true);
                  }}
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  {t("Change")}
                </Button>
              }
              description={
                <span role={passwordChanged ? "status" : undefined}>
                  {passwordChanged
                    ? t("Your password has been changed.")
                    : t("Change the password you use to sign in.")}
                </span>
              }
              icon={<IconLock />}
              title={t("Password")}
            />
          ) : null}
          <SettingsRow
            action={
              <Button
                className="h-[30px] rounded-[8px] text-[13px] font-medium"
                onClick={() => setInstructionsOpen(true)}
                size="sm"
                type="button"
                variant="secondary"
              >
                {t("Edit")}
              </Button>
            }
            description={
              instructions.error
                ? t("Couldn't load your instructions.")
                : writtenInstructions ||
                  t("None yet. Tell every agent how you want things done.")
            }
            icon={<IconNotes />}
            title={t("Standing instructions")}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection id="instrucoes" title={t("First steps")}>
        <SettingsCard>
          <SettingsRow
            action={
              <a
                className={buttonVariants({
                  variant: "secondary",
                  size: "sm",
                  className: "h-[30px] rounded-[8px] text-[13px] font-medium",
                })}
                href={firstSteps.href}
              >
                {t("Open")}
              </a>
            }
            description={t(
              "Connect an AI, pick what you want help with and create your first agent.",
            )}
            icon={<IconSparkles />}
            title={t(firstSteps.label)}
          />
        </SettingsCard>
      </SettingsSection>

      <Dialog onOpenChange={setNameOpen} open={nameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Your name")}</DialogTitle>
            <DialogDescription>
              {t("Choose the name Turno shows for you.")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            {me.data ? (
              <ProfileNameForm
                initialName={name}
                key={me.data.id}
                onSaved={() => setNameOpen(false)}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={setPasswordOpen} open={passwordOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Change password")}</DialogTitle>
            <DialogDescription>
              {t("Use your current password to choose a new one.")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <PasswordForm
              onChanged={() => {
                setPasswordChanged(true);
                setPasswordOpen(false);
              }}
            />
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={setInstructionsOpen} open={instructionsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Standing instructions")}</DialogTitle>
            <DialogDescription>
              {t(STANDING_INSTRUCTIONS_DESCRIPTION)}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4">
            <ProfileStandingInstructionsEditor />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  );
}

function ProfileStandingInstructionsEditor() {
  const { t } = useTranslation();
  const stored = useQuery(instructionsQueryOptions());
  const save = useMutation(saveInstructionsMutationOptions(queryClient));
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (stored.data !== undefined && draft === null) setDraft(stored.data);
  }, [stored.data, draft]);

  const text = draft ?? stored.data ?? "";
  const over = text.trim().length > INSTRUCTIONS_LIMIT;
  const unchanged = stored.data !== undefined && text === stored.data;

  const submit = () => {
    setProblem(null);
    setSaved(false);
    save.mutate(text, {
      onError: (thrown: Error) => setProblem(thrown.message),
      onSuccess: (asStored) => {
        setDraft(asStored);
        setSaved(true);
      },
    });
  };

  if (stored.isPending) return null;
  if (stored.error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {stored.error.message}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        aria-label={t("Standing instructions")}
        className="min-h-40"
        disabled={save.isPending}
        onChange={(event) => {
          setDraft(event.target.value);
          setSaved(false);
        }}
        placeholder={t(
          "We are two people, not a team. Write in British English, and never call our product a platform.",
        )}
        value={text}
      />
      <div className="flex flex-row items-center justify-between gap-4">
        <p
          className={
            over ? "text-destructive text-xs" : "text-muted-foreground text-xs"
          }
        >
          {t("{{count}} of {{limit}} characters", {
            count: text.trim().length,
            limit: INSTRUCTIONS_LIMIT,
          })}
        </p>
        <div className="flex flex-row items-center gap-3">
          {problem ? (
            <span className="text-destructive text-xs" role="alert">
              {problem}
            </span>
          ) : saved ? (
            <span className="text-muted-foreground text-xs">{t("Saved")}</span>
          ) : null}
          <Button
            disabled={save.isPending || over || unchanged}
            onClick={submit}
            size="sm"
          >
            {t("Save")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Appearance (/settings/appearance): theme, language, compact navigation and keyboard shortcuts.
 */
export function AppearanceSettingsPage() {
  const { t } = useTranslation();
  const { preference, setPreference } = useTheme();
  const [compact, setCompact] = useCompactNavigation();
  const compactShortcut = isMacPlatform
    ? ` ${formatHotkey(COMPACT_NAV_HOTKEY).join("")}`
    : "";

  return (
    <SettingsPage pageId="appearance" title={t("Appearance")}>
      <div id="tema">
        <PageSection title={t("Appearance")}>
          <PageRows>
            <LanguageRow />
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconLayoutSidebar />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Compact navigation")}</ItemTitle>
                <ItemDescription>
                  {t("Show the sidebar's places as one row of icons.")}
                  {compactShortcut ? (
                    <span className="ml-1 whitespace-nowrap text-muted-foreground">
                      {compactShortcut}
                    </span>
                  ) : null}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t("Compact navigation")}
                  checked={compact}
                  onCheckedChange={setCompact}
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconMoon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Theme")}</ItemTitle>
                <ItemDescription>
                  {t("Light, dark, or follow your Mac or computer.")}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Select
                  onValueChange={(value) => {
                    if (isThemePreference(value)) setPreference(value);
                  }}
                  value={preference}
                >
                  <SelectTrigger aria-label={t("Theme")}>
                    <SelectValue>{t(THEME_LABELS[preference])}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {THEME_PREFERENCES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {t(THEME_LABELS[option])}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      </div>
      <div id="mensagens">
        <PageSection title={t("Keyboard shortcuts")}>
          <PageRows>
            {HOTKEYS.map((hotkey, index) => (
              <React.Fragment key={hotkey.id}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{t(hotkey.label)}</ItemTitle>
                    <ItemDescription>{t(hotkey.description)}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="flex gap-1">
                      {formatHotkey(hotkey.combo).map((part) => (
                        <kbd
                          className="rounded-md border bg-muted px-1.5 py-0.5 font-sans text-muted-foreground text-xs"
                          key={part}
                        >
                          {part}
                        </kbd>
                      ))}
                    </span>
                  </ItemActions>
                </Item>
                {index !== HOTKEYS.length - 1 && <Separator />}
              </React.Fragment>
            ))}
          </PageRows>
        </PageSection>
      </div>
    </SettingsPage>
  );
}

/**
 * Notifications (/settings/notifications): check-ins, update routing, web push and devices.
 */
export function NotificationsSettingsPage() {
  const { t } = useTranslation();
  const desktop = desktopShell() !== null;
  return (
    <SettingsPage pageId="notifications" title={t("Notifications")}>
      <div id="acompanhamentos">
        <CheckInsSection />
      </div>
      <div id="notificacoes">
        <UpdateRoutingSection />
      </div>
      {desktop ? null : <WebPushSection />}
      <NativeDevices />
      <RecentDeliveries />
    </SettingsPage>
  );
}
