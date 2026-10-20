"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { clientsListTeam, clientsSetTeam, workspaceListMembers } from "@/api/generated/sdk.gen";
import { CheckboxField } from "@/components/checkbox-field";
import { EmptyState } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { initials } from "@/lib/initials";

const teamKey = (clientId: string) => ["clients", "team", clientId] as const;

/** Команда клиента: кто из интервьюеров видит его проекты и интервью. Видна и правится администратором. */
export function ClientTeamCard({ clientId, clientName }: { clientId: string; clientName: string }) {
  const t = useTranslations("clients.team");
  const errorMessage = useApiErrorMessage();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  const team = useQuery({
    queryKey: teamKey(clientId),
    queryFn: async () => (await clientsListTeam({ path: { client_id: clientId }, throwOnError: true })).data,
  });
  const members = useQuery({
    queryKey: ["workspace", "members"],
    queryFn: async () => (await workspaceListMembers({ throwOnError: true })).data,
    enabled: editing,
  });

  const save = useMutation({
    mutationFn: async (userIds: string[]) =>
      (
        await clientsSetTeam({
          path: { client_id: clientId },
          body: { user_ids: userIds },
          throwOnError: true,
        })
      ).data,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: teamKey(clientId) });
      await queryClient.invalidateQueries({ queryKey: ["workspace", "members"] });
      setEditing(false);
      toast.success(t("saved"));
    },
  });

  function startEditing() {
    setSelected(team.data?.map((member) => member.user_id) ?? []);
    save.reset();
    setEditing(true);
  }

  const interviewers = (members.data ?? []).filter((member) => member.role === "researcher");

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description", { name: clientName })}</CardDescription>
        <CardAction>
          <Button variant="outline" onClick={startEditing} disabled={team.isPending}>
            <UserPlus aria-hidden="true" />
            {t("edit")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {team.isPending ? (
          <ListSkeleton rows={2} rowClassName="h-10" />
        ) : team.isError ? (
          <ErrorAlert error={team.error} onRetry={() => team.refetch()} />
        ) : team.data.length === 0 ? (
          <EmptyState text={t("empty")}>
            <Button variant="outline" size="sm" onClick={startEditing}>
              {t("edit")}
            </Button>
          </EmptyState>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="client-team">
            {team.data.map((member) => (
              <li key={member.user_id} className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground"
                >
                  {initials(member.display_name)}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{member.display_name}</div>
                  <div className="truncate text-xs text-muted-foreground">{member.email}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("editTitle", { name: clientName })}</DialogTitle>
            <DialogDescription>{t("editDescription")}</DialogDescription>
          </DialogHeader>
          {save.isError ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{errorMessage(save.error)}</AlertDescription>
            </Alert>
          ) : null}
          {members.isPending ? (
            <ListSkeleton rows={3} rowClassName="h-8" />
          ) : members.isError ? (
            <ErrorAlert error={members.error} onRetry={() => members.refetch()} />
          ) : interviewers.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noInterviewers")}</p>
          ) : (
            <div className="flex max-h-64 flex-col gap-2 overflow-y-auto rounded-md border p-3">
              {interviewers.map((member) => (
                <CheckboxField
                  key={member.user_id}
                  label={`${member.display_name} · ${member.email}`}
                  checked={selected.includes(member.user_id)}
                  onChange={(checked) =>
                    setSelected((prev) =>
                      checked ? [...prev, member.user_id] : prev.filter((id) => id !== member.user_id),
                    )
                  }
                />
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(false)}>
              {t("cancel")}
            </Button>
            <Button onClick={() => save.mutate(selected)} disabled={save.isPending || members.isPending}>
              {t("save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
