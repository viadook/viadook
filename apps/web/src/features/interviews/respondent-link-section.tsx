"use client";

import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyField } from "@/components/copy-field";
import { StatusPill } from "@/components/status-pill";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import type { RespondentLinkController } from "@/features/interviews/use-respondent-link";
import { useFormatDateTime } from "@/lib/use-format-date";

/** Карточка «Ссылка для респондента»: выпуск, перевыпуск, отзыв; URL виден один раз после выпуска. */
export function RespondentLinkSection({ link }: { link: RespondentLinkController }) {
  const t = useTranslations("interviews.link");
  const errorMessage = useApiErrorMessage();
  const formatDateTime = useFormatDateTime();
  const { info, issued, issue, revoke, confirm, openConfirm, closeConfirm, closed } = link;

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
          <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4">
            <div>
              <p className="text-sm font-medium">{t("shownOnce")}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{t("copyHint")}</p>
            </div>
            <CopyField label={t("urlLabel")} value={issued.url} />
            <p className="text-sm text-muted-foreground">
              {t("expiresAt", { date: formatDateTime(issued.expires_at) })}
            </p>
          </div>
        )}
        {!issued && info && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <StatusPill tone={info.expired ? "paused" : "live"}>
              {info.expired ? t("expired") : t("active")}
            </StatusPill>
            <span className="text-muted-foreground">
              {t("expiresAt", { date: formatDateTime(info.expires_at) })}
            </span>
            <span className="basis-full text-muted-foreground">{t("hiddenHint")}</span>
          </div>
        )}
        {!info && !issued && <p className="text-sm text-muted-foreground">{t("none")}</p>}
        {closed ? (
          <p className="text-sm text-muted-foreground">{t("closed")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {info ? (
              <>
                <Button variant="outline" onClick={() => openConfirm("reissue")}>
                  {t("reissue")}
                </Button>
                <Button variant="outline" onClick={() => openConfirm("revoke")}>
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
