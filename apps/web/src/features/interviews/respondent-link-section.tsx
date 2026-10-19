"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import type { InterviewDetail, RespondentLinkIssued } from "@/api/generated/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyField } from "@/components/copy-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { interviewsApi, interviewsKey } from "@/features/interviews/queries";
import { useFormatDateTime } from "@/lib/use-format-date";

type Confirm = "reissue" | "revoke" | null;

export function RespondentLinkSection({ interview }: { interview: InterviewDetail }) {
  const t = useTranslations("interviews.link");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const formatDateTime = useFormatDateTime();
  const [issued, setIssued] = useState<RespondentLinkIssued | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  const link = interview.respondent_link;
  const closed = interview.status === "finished" || interview.archived_at !== null;

  const refresh = () => queryClient.invalidateQueries({ queryKey: interviewsKey });

  const issue = useMutation({
    mutationFn: () => interviewsApi.issueLink(interview.id),
    onSuccess: async (result) => {
      setIssued(result);
      setConfirm(null);
      await refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: () => interviewsApi.revokeLink(interview.id),
    onSuccess: async () => {
      setIssued(null);
      setConfirm(null);
      toast.success(t("revoked"));
      await refresh();
    },
  });

  const closeConfirm = () => {
    setConfirm(null);
    issue.reset();
    revoke.reset();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {issue.isError && confirm === null && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(issue.error)}</AlertDescription>
          </Alert>
        )}
        {issued && (
          <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <p className="text-sm font-medium">{t("issuedOnce")}</p>
            <CopyField label={t("urlLabel")} value={issued.url} />
            <p className="text-sm text-muted-foreground">
              {t("expiresAt", { date: formatDateTime(issued.expires_at) })}
            </p>
          </div>
        )}
        {!issued && link && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {link.expired ? (
              <Badge variant="destructive">{t("expired")}</Badge>
            ) : (
              <Badge variant="secondary">{t("active")}</Badge>
            )}
            <span className="text-muted-foreground">
              {t("expiresAt", { date: formatDateTime(link.expires_at) })}
            </span>
            <span className="text-muted-foreground">{t("hiddenHint")}</span>
          </div>
        )}
        {!link && !issued && <p className="text-sm text-muted-foreground">{t("none")}</p>}
        {closed ? (
          <p className="text-sm text-muted-foreground">{t("closed")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {link ? (
              <>
                <Button variant="outline" onClick={() => setConfirm("reissue")}>
                  {t("reissue")}
                </Button>
                <Button variant="outline" onClick={() => setConfirm("revoke")}>
                  {t("revoke")}
                </Button>
              </>
            ) : (
              <Button onClick={() => issue.mutate()} disabled={issue.isPending}>
                {t("issue")}
              </Button>
            )}
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={confirm === "reissue"}
        onOpenChange={(open) => !open && closeConfirm()}
        title={t("reissueTitle")}
        description={t("reissueWarning")}
        confirmLabel={t("reissueConfirm")}
        pending={issue.isPending}
        error={issue.isError ? errorMessage(issue.error) : null}
        onConfirm={() => issue.mutate()}
        destructive
      />
      <ConfirmDialog
        open={confirm === "revoke"}
        onOpenChange={(open) => !open && closeConfirm()}
        title={t("revokeTitle")}
        description={t("revokeWarning")}
        confirmLabel={t("revokeConfirm")}
        pending={revoke.isPending}
        error={revoke.isError ? errorMessage(revoke.error) : null}
        onConfirm={() => revoke.mutate()}
        destructive
      />
    </Card>
  );
}
