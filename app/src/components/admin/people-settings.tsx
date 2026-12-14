import {
  IconDots,
  IconLock,
  IconMail,
  IconSearch,
  IconShieldCheck,
  IconUser,
  IconUsers,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import {
  CreatePersonDialog,
  InvitePersonDialog,
} from "@/components/people/person-dialogs";
import { Aviso } from "@/components/ui/aviso";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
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
import { useIsMobile } from "@/hooks/use-mobile";
import i18n from "@/i18n";
import {
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { terminateMemberComputersMutationOptions } from "@/lib/enterprise/mutations";
import { shownPersonRole } from "@/lib/in-background";
import {
  cancelInvitationMutationOptions,
  setPersonAccessMutationOptions,
  setPersonRoleMutationOptions,
} from "@/lib/people/mutations";
import {
  emailStatusQueryOptions,
  type OpenInvitation,
  openInvitationsQueryOptions,
  type Person,
  peopleKeys,
  peopleListQueryOptions,
} from "@/lib/people/queries";
import { queryClient } from "@/query-client";

/** What each provider is called, since the id it registers under is not a name. */
const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
};

/**
 * The second line of a person's row: how they got here, and when they were last here.
 *
 * The address is the title, so this is everything else worth knowing at a glance while deciding
 * whether somebody should still have access.
 */
function describe(person: Person): string {
  const providers = person.providers
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
  const when = person.lastSignedInAt
    ? i18n.t("last signed in {{date}}", {
        date: new Date(person.lastSignedInAt).toLocaleDateString(i18n.language),
      })
    : i18n.t("never signed in");
  const from = providers || i18n.t("no provider");

  if (person.revoked)
    return i18n.t("Access removed · {{providers}} · {{when}}", {
      providers: from,
      when,
    });
  if (person.configuredAdmin) {
    return i18n.t("Admin by configuration · {{when}}", { when });
  }
  return i18n.t("{{providers}} · {{when}}", { providers: from, when });
}

/**
 * THE CONTENT of Admin People, without its Settings shell (#358).
 *
 * The old `/admin/people` route renders it under `SettingsPage`; the new People and access page
 * embeds the same component. The Invite and Create buttons are here because their dialogs and
 * the permission that enables them are here.
 */
export function PeopleSettings() {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [removing, setRemoving] = useState<Person | null>(null);
  const [cancellingInvite, setCancellingInvite] =
    useState<OpenInvitation | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /*
   * Debounced, so typing a name is one request rather than one per keystroke against an aggregate
   * over every user in the deployment.
   */
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const people = useInfiniteQuery(peopleListQueryOptions(query));
  const rows = people.data?.pages.flatMap((page) => page.people) ?? [];
  const currentUser = useQuery(currentUserQueryOptions());
  const providers = useQuery(authProvidersQueryOptions());
  const emailStatus = useQuery(emailStatusQueryOptions());
  /** The create and invite routes exist only where the deployment advertises them. */
  const canProvision = providers.data?.peopleProvisioning === true;
  const openInvitations = useQuery(openInvitationsQueryOptions(canProvision));
  const invitations = openInvitations.data ?? [];
  const setRole = useMutation(setPersonRoleMutationOptions(queryClient));
  const setAccess = useMutation(setPersonAccessMutationOptions(queryClient));
  const cancelInvitation = useMutation(
    cancelInvitationMutationOptions(queryClient),
  );
  // Offboarding: stops this person's Bots' computers, keeping their disks. Access is unchanged.
  const terminate = useMutation(terminateMemberComputersMutationOptions());

  // The server refuses these too. Disabling them here is so the screen does not offer something it
  // knows will be refused, not so the rule is enforced in the browser.
  const failure =
    setRole.error ??
    setAccess.error ??
    terminate.error ??
    cancelInvitation.error;

  const phone = useIsMobile();
  const invite = () => {
    setNotice(null);
    setInviteOpen(true);
  };
  const create = () => {
    setNotice(null);
    setCreateOpen(true);
  };

  return (
    <>
      {/*
        WHERE INVITATIONS COME FROM, ABOVE THE LIST: the design draws the one notice an
        administrator has to read before approving anybody. The link to the environment variable
        is the same explanation the section used to carry.
      */}
      {emailStatus.data ? (
        emailStatus.data.configured ? (
          <p className="text-muted-foreground text-sm" role="status">
            {t("Email delivery: configured")}
            {` · ${t("Sender: {{from}}", { from: emailStatus.data.from })}`}
            {emailStatus.data.testDomain
              ? ` · ${t("Test mode: it only delivers to the account owner.")}`
              : ""}
          </p>
        ) : (
          <Aviso tone="info">
            <div className="flex w-full items-center justify-between gap-4">
              <span>
                {t(
                  "Email delivery isn't set up. Invitation links appear so you can copy them.",
                )}
              </span>
              <details className="shrink-0">
                <summary className="cursor-pointer list-none text-primary underline-offset-2 hover:underline [&::-webkit-details-marker]:hidden">
                  {t("See how to configure")}
                </summary>
                <p className="mt-2 text-muted-foreground">
                  {t("This is set in the server environment as")}{" "}
                  <code className="rounded bg-muted px-1 font-mono">
                    INITIAL_ADMIN_EMAILS
                  </code>
                  .
                </p>
              </details>
            </div>
          </Aviso>
        )
      ) : null}
      <PageSection
        action={
          !phone && canProvision ? (
            <Button onClick={invite} size="sm" variant="outline">
              {t("Invite")}
            </Button>
          ) : undefined
        }
        title={t("Who is here")}
      >
        {notice ? (
          <p className="mt-4 text-muted-foreground text-sm" role="status">
            {notice}
          </p>
        ) : null}
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
        {terminate.data ? (
          <p className="mt-4 text-muted-foreground text-sm" role="status">
            Stopped {terminate.data.stopped.length}{" "}
            {terminate.data.stopped.length === 1 ? "computer" : "computers"}
            {terminate.data.failed.length > 0
              ? `. ${terminate.data.failed.length} couldn't be stopped`
              : ""}
            . Their disks are kept.
          </p>
        ) : null}
        {/*
          Server-side search. Filtering what already arrived would only search the first page, which
          is the opposite of what somebody looking for a colleague needs.
        */}
        {people.isPending ? null : people.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            Couldn't load people. Reload the page.
          </p>
        ) : rows.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconUsers}
            title={query ? t("No matches") : t("Nobody is here yet")}
          >
            {query
              ? t('Nobody matches "{{query}}".', { query })
              : t("People you create or who sign in show here.")}
          </PageEmpty>
        ) : (
          <PageRows>
            {rows.map((person, index) => {
              const isSelf = person.id === currentUser.data?.id;
              const busy = setRole.isPending || setAccess.isPending;

              return (
                <StaggerItem index={index} key={person.id}>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      {person.revoked ? (
                        <IconLock />
                      ) : person.role === "admin" ? (
                        <IconShieldCheck />
                      ) : (
                        <IconUser />
                      )}
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{person.name ?? person.email}</ItemTitle>
                      <ItemDescription>
                        {person.name ? `${person.email} · ` : ""}
                        {describe(person)}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="max-sm:w-full max-sm:justify-end">
                      {person.revoked ? (
                        <Button
                          disabled={busy}
                          onClick={() =>
                            setAccess.mutate({
                              userId: person.id,
                              revoked: false,
                            })
                          }
                          size="sm"
                          variant="outline"
                        >
                          {t("Restore")}
                        </Button>
                      ) : (
                        <>
                          {/*
                           * The design puts the word beside the switch: a bare toggle gives no
                           * clue whether it means "this person is an administrator" or something
                           * already said above.
                           */}
                          <span className="flex items-center gap-2">
                            <Switch
                              aria-label={t("Admin: {{email}}", {
                                email: person.email,
                              })}
                              checked={
                                shownPersonRole(person, setRole) === "admin"
                              }
                              disabled={
                                busy || person.configuredAdmin || isSelf
                              }
                              onCheckedChange={(checked) =>
                                setRole.mutate({
                                  userId: person.id,
                                  role: checked ? "admin" : "user",
                                })
                              }
                            />
                            <span className="text-sm">
                              {t("Administrator")}
                            </span>
                          </span>
                          {/*
                           * THE LOUDER ACTIONS GO UNDER THE DOTS, as the design draws them: the
                           * row keeps one control beside the name on a phone instead of wrapping
                           * two buttons and a switch.
                           */}
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <Button
                                  aria-label={t("More actions for {{name}}", {
                                    name: person.name ?? person.email,
                                  })}
                                  size="icon-sm"
                                  variant="ghost"
                                />
                              }
                            >
                              <IconDots />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                              align="end"
                              className="min-w-52"
                            >
                              <DropdownMenuItem
                                disabled={terminate.isPending}
                                onClick={() => terminate.mutate(person.id)}
                              >
                                {t("Stop computers")}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={
                                  busy || isSelf || person.configuredAdmin
                                }
                                onClick={() => {
                                  setNotice(null);
                                  setRemoving(person);
                                }}
                                variant="destructive"
                              >
                                {t("Remove access")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </>
                      )}
                    </ItemActions>
                  </Item>
                  {index !== rows.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}

        {/*
          Only when there is one. A button that says there is more when there is not is worse than
          no button, and this list ends for most deployments on the first page.
        */}
        {people.hasNextPage ? (
          <Button
            className="mt-4"
            disabled={people.isFetchingNextPage}
            onClick={() => people.fetchNextPage()}
            size="sm"
            variant="outline"
          >
            {people.isFetchingNextPage ? t("Loading…") : t("Show more")}
          </Button>
        ) : null}

        {/*
          THE SEARCH SITS UNDER THE CARD, WITH CREATE BESIDE IT, as the design draws the tab:
          the list is what the person came to read, and the field is how they narrow it.
        */}
        <div className="mt-4 flex items-center gap-2">
          <InputGroup className="min-w-0 flex-1">
            <InputGroupAddon>
              <IconSearch />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={t("Search people")}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search by name or address")}
              value={search}
            />
          </InputGroup>
          {canProvision ? (
            <Button onClick={create} size="sm">
              {t("Create")}
            </Button>
          ) : null}
        </div>
        {phone && canProvision ? (
          <Button className="mt-3" onClick={invite} size="sm" variant="outline">
            {t("Invite")}
          </Button>
        ) : null}
        <p className="mt-4 text-muted-foreground text-sm">
          {t(
            "Addresses configured by the administrator are always admins. You can't change them here.",
          )}
        </p>
      </PageSection>
      {canProvision && invitations.length > 0 ? (
        <PageSection title={t("Open invitations")}>
          <PageRows>
            {invitations.map((invitation, index) => {
              const invitedBy =
                invitation.invitedByName ?? invitation.invitedByEmail;
              const sentOn = new Date(invitation.createdAt).toLocaleDateString(
                i18n.language,
              );
              return (
                <StaggerItem index={index} key={invitation.id}>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconMail />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{invitation.email}</ItemTitle>
                      <ItemDescription>
                        {invitedBy
                          ? t("Invited by {{who}} · {{date}}", {
                              who: invitedBy,
                              date: sentOn,
                            })
                          : t("Invited on {{date}}", { date: sentOn })}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions className="max-sm:w-full max-sm:justify-end">
                      <Button
                        disabled={cancelInvitation.isPending}
                        onClick={() => {
                          setNotice(null);
                          setCancellingInvite(invitation);
                        }}
                        size="sm"
                        variant="outline"
                      >
                        {t("Cancel invitation")}
                      </Button>
                    </ItemActions>
                  </Item>
                  {index !== invitations.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        </PageSection>
      ) : null}
      {canProvision ? (
        <>
          <CreatePersonDialog
            onCreated={(person) => {
              setNotice(
                t("{{name}} was created.", {
                  name: person.name ?? person.email,
                }),
              );
            }}
            onOpenChange={setCreateOpen}
            open={createOpen}
          />
          <InvitePersonDialog
            onInvited={(invitation) => {
              void queryClient.invalidateQueries({
                queryKey: peopleKeys.invitations(),
              });
              setNotice(
                t("Invitation created for {{email}}.", {
                  email: invitation.email,
                }),
              );
            }}
            onOpenChange={setInviteOpen}
            open={inviteOpen}
          />
        </>
      ) : null}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        open={removing !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Remove access")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4">
            <p className="text-muted-foreground text-sm leading-relaxed">
              {t(
                "Remove access for {{name}}? They can no longer sign in. Their agents and data stay, and you can restore access later.",
                { name: removing?.name ?? removing?.email ?? "" },
              )}
            </p>
            {setAccess.error ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {setAccess.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              disabled={setAccess.isPending}
              onClick={() => setRemoving(null)}
              type="button"
              variant="outline"
            >
              {t("Cancel")}
            </Button>
            <Button
              disabled={setAccess.isPending}
              onClick={() => {
                if (!removing) return;
                setAccess.mutate(
                  { userId: removing.id, revoked: true },
                  { onSuccess: () => setRemoving(null) },
                );
              }}
              variant="destructive"
            >
              {setAccess.isPending ? t("Removing…") : t("Remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        onOpenChange={(open) => {
          if (!open) setCancellingInvite(null);
        }}
        open={cancellingInvite !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Cancel invitation")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4">
            <p className="text-muted-foreground text-sm leading-relaxed">
              {t(
                "Cancel the invitation for {{email}}? The link stops working immediately and cannot be undone.",
                { email: cancellingInvite?.email ?? "" },
              )}
            </p>
            {cancelInvitation.error ? (
              <p className="mt-3 text-destructive text-sm" role="alert">
                {cancelInvitation.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              disabled={cancelInvitation.isPending}
              onClick={() => setCancellingInvite(null)}
              type="button"
              variant="outline"
            >
              {t("Keep")}
            </Button>
            <Button
              disabled={cancelInvitation.isPending}
              onClick={() => {
                if (!cancellingInvite) return;
                const target = cancellingInvite;
                cancelInvitation.mutate(target.id, {
                  onSuccess: () => {
                    setCancellingInvite(null);
                    setNotice(
                      t("Invitation cancelled for {{email}}.", {
                        email: target.email,
                      }),
                    );
                  },
                });
              }}
              variant="destructive"
            >
              {cancelInvitation.isPending
                ? t("Cancelling…")
                : t("Cancel invitation")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
