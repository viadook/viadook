"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import type { AnalysisOut } from "@/api/generated/types.gen";
import { CheckboxField } from "@/components/checkbox-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { useStartAnalysis } from "./queries";

/** Запуск анализа: отметка о согласии респондента обязательна, недоступные на сервере модули отключены. */
export function StartCard({
  interviewId,
  analysis,
  rerun,
}: {
  interviewId: string;
  analysis: AnalysisOut;
  rerun: boolean;
}) {
  const t = useTranslations("analysis");
  const errorMessage = useApiErrorMessage();
  const start = useStartAnalysis(interviewId);
  const { capabilities } = analysis;
  const [consent, setConsent] = useState(false);
  const [transcript, setTranscript] = useState(true);
  const [face, setFace] = useState(true);
  const reason = analysis.cannot_start_reason;

  return (
    <form
      className="flex max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        start.mutate({
          confirm_consent: consent,
          transcript: transcript && capabilities.transcript,
          face: face && capabilities.face,
        });
      }}
    >
      {rerun ? null : <p className="text-sm text-muted-foreground">{t("start.description")}</p>}
      {!capabilities.ffmpeg ? (
        <Alert variant="destructive">
          <AlertDescription>{t("start.noFfmpeg")}</AlertDescription>
        </Alert>
      ) : null}
      {reason ? (
        <Alert>
          <AlertDescription>
            {t.has(`cannotStart.${reason}`) ? t(`cannotStart.${reason}`) : reason}
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-col gap-2">
        <CheckboxField label={t("start.consent")} checked={consent} onChange={setConsent} />
        <div className="flex flex-col gap-2 pl-6">
          <CheckboxField
            label={capabilities.transcript ? t("start.transcript") : t("start.transcriptOff")}
            checked={transcript && capabilities.transcript}
            onChange={setTranscript}
            disabled={!capabilities.transcript}
          />
          <CheckboxField
            label={capabilities.face ? t("start.face") : t("start.faceOff")}
            checked={face && capabilities.face}
            onChange={setFace}
            disabled={!capabilities.face}
          />
        </div>
      </div>
      <p className="max-w-prose text-xs text-muted-foreground">{t("start.limits")}</p>
      {start.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(start.error)}</AlertDescription>
        </Alert>
      ) : null}
      <div>
        <Button
          type="submit"
          disabled={!consent || !analysis.can_start || !capabilities.ffmpeg || start.isPending}
        >
          {t(rerun ? "start.rerun" : "start.submit")}
        </Button>
      </div>
    </form>
  );
}
