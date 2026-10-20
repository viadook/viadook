"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import {
  workspaceChangeRole,
  workspaceCreateInvite,
  workspaceListInvites,
  workspaceListMembers,
  workspaceRemoveMember,
  workspaceResetPassword,
  workspaceRevokeInvite,
} from "@/api/generated/sdk.gen";
import type { InviteCreated, InviteOut, MemberOut, Role } from "@/api/generated/types.gen";
import { ActionsMenu } from "@/components/actions-menu";
import { ColumnHeader } from "@/components/column-header";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyField } from "@/components/copy-field";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { StatusPill, type StatusTone } from "@/components/status-pill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { initials } from "@/lib/initials";
import { useFormatDate, useFormatDateTime } from "@/lib/use-format-date";
import { AddMemberDialog } from "./add-member-dialog";
import { type Credentials, CredentialsDialog } from "./credentials-dialog";

const ROLES: Role[] = ["admin", "researcher"];
const membersKey = ["workspace", "members"] as const;
const invitesKey = ["workspace", "invites"] as const;

const INVITE_TONE: Record<InviteOut["status"], StatusTone> = {
  pending: "waiting",
  accepted: "live",
  expired: "planned",
};

function RoleSelect({
  value,
  onChange,
  label,
  disabled,
  id,
}: {
  value: Role;
  onChange: (role: Role) => void;
  label: string;
  disabled?: boolean;
  id?: string;
}) {
  const t = useTranslations("workspace.role");
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Role)} disabled={disabled}>
      <SelectTrigger id={id} size="sm" className="w-44" aria-label={id ? undefined : label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLES.map((role) => (
          <SelectItem key={role} value={role}>
            {t(role)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function MembersCard() {
  const t = useTranslations("workspace.members");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const me = useMe();
  const [removing, setRemoving] = useState<MemberOut | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<MemberOut | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);

  const members = useQuery({
    queryKey: membersKey,
    queryFn: async () => (await workspaceListMembers({ throwOnError: true })).data,
  });

  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: Role }) =>
      workspaceChangeRole({ path: { user_id: userId }, body: { role }, throwOnError: true }),
    onSuccess: () => {
      toast.success(t("roleChanged"));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: membersKey }),
  });

  const remove = useMutation({
    mutationFn: (userId: string) => workspaceRemoveMember({ path: { user_id: userId }, throwOnError: true }),
    onSuccess: async () => {
      setRemoving(null);
      toast.success(t("removed"));
      await queryClient.invalidateQueries({ queryKey: membersKey });
    },
  });

  const reset = useMutation({
    mutationFn: async (member: MemberOut) => ({
      member,
      password: (await workspaceResetPassword({ path: { user_id: member.user_id }, throwOnError: true })).data
        .temporary_password,
    }),
    onSuccess: async ({ member, password }) => {
      setResetting(null);
      setCredentials({
        email: member.email,
        displayName: member.display_name,
        temporaryPassword: password,
        kind: "reset",
      });
      await queryClient.invalidateQueries({ queryKey: membersKey });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
        <CardAction>
          <Button onClick={() => setAdding(true)}>
            <UserPlus aria-hidden="true" />
            {t("add")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0">
        {changeRole.isError && (
          <div className="px-5">
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(changeRole.error)}</AlertDescription>
            </Alert>
          </div>
        )}
        {members.isPending ? (
          <div className="px-5">
            <ListSkeleton rows={3} rowClassName="h-14" />
          </div>
        ) : members.isError ? (
          <div className="px-5">
            <ErrorAlert error={members.error} onRetry={() => members.refetch()} />
          </div>
        ) : (
          <div className="border-t">
            <Table aria-label={t("title")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <ColumnHeader className="pl-5">{t("name")}</ColumnHeader>
                  <ColumnHeader>{t("roleLabel")}</ColumnHeader>
                  <ColumnHeader>{t("clients")}</ColumnHeader>
                  <ColumnHeader className="pr-4">
                    <span className="sr-only">{t("actions")}</span>
                  </ColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.data.map((member) => {
                  const isMe = member.user_id === me.data?.user.id;
                  return (
                    <TableRow key={member.user_id} className="h-14">
                      <TableCell className="pl-5">
                        <div className="flex items-center gap-3">
                          <span
                            aria-hidden="true"
                            className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground"
                          >
                            {initials(member.display_name)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 font-semibold">
                              {member.display_name}
                              {isMe && <Badge variant="secondary">{t("you")}</Badge>}
                              {member.must_change_password && (
                                <Badge variant="outline">{t("mustChange")}</Badge>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">{member.email}</div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <RoleSelect
                          value={member.role}
                          label={t("roleOf", { name: member.display_name })}
                          disabled={changeRole.isPending}
                          onChange={(role) => {
                            changeRole.reset();
                            changeRole.mutate({ userId: member.user_id, role });
                          }}
                        />
                      </TableCell>
                      <TableCell className="max-w-64 text-sm text-muted-foreground">
                        {member.role === "admin"
                          ? t("allClients")
                          : (member.clients ?? []).length > 0
                            ? (member.clients ?? []).map((client) => client.name).join(", ")
                            : t("noClients")}
                      </TableCell>
                      <TableCell className="w-12 pr-4 text-right">
                        {!isMe && (
                          <ActionsMenu label={t("menu", { name: member.display_name })}>
                            <DropdownMenuItem
                              onSelect={() => {
                                reset.reset();
                                setResetting(member);
                              }}
                            >
                              {t("resetPassword")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => {
                                remove.reset();
                                setRemoving(member);
                              }}
                            >
                              {t("remove")}
                            </DropdownMenuItem>
                          </ActionsMenu>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      <AddMemberDialog
        open={adding}
        onOpenChange={setAdding}
        onCreated={(member) =>
          setCredentials({
            email: member.email,
            displayName: member.display_name,
            temporaryPassword: member.temporary_password,
            kind: "created",
          })
        }
      />
      <CredentialsDialog credentials={credentials} onClose={() => setCredentials(null)} />
      <ConfirmDialog
        open={resetting !== null}
        onOpenChange={(open) => !open && setResetting(null)}
        title={t("resetTitle")}
        description={t("resetWarning", { name: resetting?.display_name ?? "" })}
        confirmLabel={t("resetConfirm")}
        pending={reset.isPending}
        error={reset.isError ? errorMessage(reset.error) : null}
        onConfirm={() => resetting && reset.mutate(resetting)}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t("removeTitle")}
        description={t("removeWarning", { name: removing?.display_name ?? "" })}
        confirmLabel={t("removeConfirm")}
        pending={remove.isPending}
        error={remove.isError ? errorMessage(remove.error) : null}
        onConfirm={() => removing && remove.mutate(removing.user_id)}
        destructive
      />
    </Card>
  );
}

function InvitesCard() {
  const t = useTranslations("workspace.invites");
  const tr = useTranslations("workspace.role");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const formatDate = useFormatDate();
  const formatDateTime = useFormatDateTime();
  const [role, setRole] = useState<Role>("researcher");
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const [revoking, setRevoking] = useState<InviteOut | null>(null);

  const invites = useQuery({
    queryKey: invitesKey,
    queryFn: async () => (await workspaceListInvites({ throwOnError: true })).data,
  });

  const create = useMutation({
    mutationFn: () => workspaceCreateInvite({ body: { role }, throwOnError: true }),
    onSuccess: async (response) => {
      setCreated(response.data);
      toast.success(t("created"));
      await queryClient.invalidateQueries({ queryKey: invitesKey });
    },
  });

  const revoke = useMutation({
    mutationFn: (inviteId: string) =>
      workspaceRevokeInvite({ path: { invite_id: inviteId }, throwOnError: true }),
    onSuccess: async () => {
      setRevoking(null);
      toast.success(t("revoked"));
      await queryClient.invalidateQueries({ queryKey: invitesKey });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0">
        <div className="flex flex-col gap-4 px-5">
          {create.isError && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(create.error)}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-role">{t("role")}</Label>
              <RoleSelect id="invite-role" label={t("role")} value={role} onChange={setRole} />
            </div>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              {t("create")}
            </Button>
          </div>
          {created && (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4">
              <div>
                <p className="text-sm font-medium">{t("shownOnce")}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{t("copyHint")}</p>
              </div>
              <CopyField label={t("urlLabel")} value={created.url} />
              <p className="text-sm text-muted-foreground">
                {t("createdFor", { role: tr(created.role), date: formatDateTime(created.expires_at) })}
              </p>
            </div>
          )}
        </div>

        {invites.isPending ? (
          <div className="px-5">
            <ListSkeleton rows={2} rowClassName="h-14" />
          </div>
        ) : invites.isError ? (
          <div className="px-5">
            <ErrorAlert error={invites.error} onRetry={() => invites.refetch()} />
          </div>
        ) : invites.data.length === 0 ? (
          <div className="px-5">
            <EmptyState text={t("empty")} />
          </div>
        ) : (
          <div className="border-t">
            <Table aria-label={t("label")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <ColumnHeader className="pl-5">{t("role")}</ColumnHeader>
                  <ColumnHeader>{t("status")}</ColumnHeader>
                  <ColumnHeader>{t("createdAt")}</ColumnHeader>
                  <ColumnHeader>{t("expiresAt")}</ColumnHeader>
                  <ColumnHeader className="pr-4">
                    <span className="sr-only">{t("actions")}</span>
                  </ColumnHeader>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.data.map((invite) => (
                  <TableRow key={invite.id} className="h-14">
                    <TableCell className="pl-5 font-medium">{tr(invite.role)}</TableCell>
                    <TableCell>
                      <StatusPill tone={INVITE_TONE[invite.status]}>
                        {t(`statuses.${invite.status}`)}
                      </StatusPill>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(invite.created_at)}</TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(invite.expires_at)}</TableCell>
                    <TableCell className="pr-4 text-right">
                      {invite.status !== "accepted" && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={t("revokeNamed", {
                            role: tr(invite.role),
                            date: formatDate(invite.created_at),
                          })}
                          onClick={() => {
                            revoke.reset();
                            setRevoking(invite);
                          }}
                        >
                          {t("revoke")}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t("revokeTitle")}
        description={t("revokeWarning")}
        confirmLabel={t("revokeConfirm")}
        pending={revoke.isPending}
        error={revoke.isError ? errorMessage(revoke.error) : null}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        destructive
      />
    </Card>
  );
}

export function WorkspacePage() {
  const t = useTranslations("workspace");
  const me = useMe();

  if (me.data && me.data.role !== "admin") {
    return (
      <div>
        <PageHeader title={t("title")} />
        <Alert variant="destructive">
          <AlertDescription>{t("adminOnly")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex flex-col gap-4">
        <MembersCard />
        <InvitesCard />
      </div>
    </div>
  );
}
