"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import {
  workspaceChangeRole,
  workspaceCreateInvite,
  workspaceListInvites,
  workspaceListMembers,
  workspaceRemoveMember,
  workspaceRevokeInvite,
} from "@/api/generated/sdk.gen";
import type { InviteCreated, InviteOut, MemberOut, Role } from "@/api/generated/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyField } from "@/components/copy-field";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { useFormatDateTime } from "@/lib/use-format-date";

const ROLES: Role[] = ["admin", "researcher"];
const membersKey = ["workspace", "members"] as const;
const invitesKey = ["workspace", "invites"] as const;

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

function MembersSection() {
  const t = useTranslations("workspace.members");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const me = useMe();
  const [removing, setRemoving] = useState<MemberOut | null>(null);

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

  return (
    <section className="flex flex-col gap-4" aria-labelledby="members-heading">
      <h2 id="members-heading" className="text-lg font-semibold">
        {t("title")}
      </h2>
      {changeRole.isError && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(changeRole.error)}</AlertDescription>
        </Alert>
      )}
      {members.isPending ? (
        <ListSkeleton rows={3} />
      ) : members.isError ? (
        <ErrorAlert error={members.error} onRetry={() => members.refetch()} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("email")}</TableHead>
              <TableHead>{t("roleLabel")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.data.map((member) => (
              <TableRow key={member.user_id}>
                <TableCell className="font-medium">
                  {member.display_name}
                  {member.user_id === me.data?.user.id && (
                    <Badge variant="secondary" className="ml-2">
                      {t("you")}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">{member.email}</TableCell>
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
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      remove.reset();
                      setRemoving(member);
                    }}
                    aria-label={t("removeNamed", { name: member.display_name })}
                  >
                    {t("remove")}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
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
    </section>
  );
}

function InvitesSection() {
  const t = useTranslations("workspace.invites");
  const tr = useTranslations("workspace.role");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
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
    <section className="flex flex-col gap-4" aria-labelledby="invites-heading">
      <h2 id="invites-heading" className="text-lg font-semibold">
        {t("title")}
      </h2>
      <Card>
        <CardHeader>
          <CardTitle role="heading" aria-level={3}>
            {t("createTitle")}
          </CardTitle>
          <CardDescription>{t("createHint")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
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
            <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <p className="text-sm font-medium">{t("shownOnce")}</p>
              <CopyField label={t("urlLabel")} value={created.url} />
              <p className="text-sm text-muted-foreground">
                {t("createdFor", { role: tr(created.role), date: formatDateTime(created.expires_at) })}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {invites.isPending ? (
        <ListSkeleton rows={2} />
      ) : invites.isError ? (
        <ErrorAlert error={invites.error} onRetry={() => invites.refetch()} />
      ) : invites.data.length === 0 ? (
        <EmptyState text={t("empty")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("role")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead>{t("createdAt")}</TableHead>
              <TableHead>{t("expiresAt")}</TableHead>
              <TableHead>
                <span className="sr-only">{t("actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {invites.data.map((invite) => (
              <TableRow key={invite.id}>
                <TableCell>{tr(invite.role)}</TableCell>
                <TableCell>
                  <Badge variant={invite.status === "pending" ? "secondary" : "outline"}>
                    {t(`statuses.${invite.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{formatDateTime(invite.created_at)}</TableCell>
                <TableCell className="text-muted-foreground">{formatDateTime(invite.expires_at)}</TableCell>
                <TableCell className="text-right">
                  {invite.status !== "accepted" && (
                    <Button
                      variant="outline"
                      size="sm"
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
      )}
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
    </section>
  );
}

export function WorkspacePage() {
  const t = useTranslations("workspace");
  const me = useMe();

  if (me.data && me.data.role !== "admin") {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        <PageHeader title={t("title")} />
        <Alert variant="destructive">
          <AlertDescription>{t("adminOnly")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-8">
      <PageHeader title={t("title")} />
      <MembersSection />
      <InvitesSection />
    </div>
  );
}
