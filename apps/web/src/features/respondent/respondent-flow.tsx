"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleCheck, Clock, Laptop, Link2Off } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { ConsentScreen } from "./consent-screen";
import { createSession, fetchLinkInfo, linkInfoQueryKey } from "./respondent-api";
import { MessageScreen } from "./screens";
import { clearSessionToken, readSessionToken, saveSessionToken } from "./session-store";
import { SessionView } from "./session-view";
import { RespondentShell } from "./shell";
import { useRespondentErrorMessage } from "./use-respondent-error";
import { isUnsupportedBrowser, pickDevice, readBrowserEnvironment, wizardSteps } from "./wizard";

/** Весь путь респондента по ссылке: ссылка → согласие → сессия → мастер → интервью. */
export function RespondentFlow({ linkToken }: { linkToken: string }) {
  const t = useTranslations("respondent");
  const tc = useTranslations("common");
  const errorMessage = useRespondentErrorMessage();

  // undefined — ещё не читали sessionStorage (на сервере его нет)
  const [sessionToken, setSessionToken] = useState<string | null | undefined>(undefined);
  const [unsupported, setUnsupported] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);

  useEffect(() => {
    setSessionToken(readSessionToken(linkToken));
  }, [linkToken]);

  const linkQuery = useQuery({
    queryKey: linkInfoQueryKey(linkToken),
    queryFn: () => fetchLinkInfo(linkToken),
    retry: false,
  });
  const info = linkQuery.data;

  const handleSessionLost = useCallback(() => {
    clearSessionToken(linkToken);
    setSessionToken(null);
  }, [linkToken]);

  const start = useMutation({
    mutationFn: async () => {
      if (!info) throw new Error("link is not loaded");
      const device = pickDevice(info.devices)?.device === "phone" ? "phone" : "computer";
      return createSession(linkToken, device, info.consent_version);
    },
    onSuccess: (session) => {
      saveSessionToken(linkToken, session.token);
      setSessionToken(session.token);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "unsupported_device") setUnsupported(true);
    },
  });

  if (linkQuery.isError) {
    const error = linkQuery.error;
    if (error instanceof ApiError && error.code === "link_expired") {
      return (
        <RespondentShell>
          <MessageScreen
            icon={Clock}
            title={t("linkExpired.title")}
            description={t("linkExpired.description")}
          />
        </RespondentShell>
      );
    }
    if (error instanceof ApiError && error.code === "link_invalid") {
      return (
        <RespondentShell>
          <MessageScreen
            icon={Link2Off}
            title={t("linkInvalid.title")}
            description={t("linkInvalid.description")}
          />
        </RespondentShell>
      );
    }
    return (
      <RespondentShell>
        <Alert variant="destructive" role="alert">
          <AlertDescription className="flex flex-col gap-3">
            {errorMessage(error)}
            <Button variant="outline" size="sm" className="w-fit" onClick={() => linkQuery.refetch()}>
              {tc("retry")}
            </Button>
          </AlertDescription>
        </Alert>
      </RespondentShell>
    );
  }

  if (!info || sessionToken === undefined) {
    return (
      <RespondentShell>
        <div className="flex flex-col gap-4" aria-busy="true">
          <p className="sr-only">{t("loading")}</p>
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-40 w-full" />
        </div>
      </RespondentShell>
    );
  }

  // С токеном сессии показываем SessionView: он докачает запись с устройства и скажет «спасибо»
  if (info.status === "finished" && !sessionToken) {
    return (
      <RespondentShell title={info.interview_title}>
        <MessageScreen
          icon={CircleCheck}
          tone="success"
          title={t("finished.title")}
          description={t("finished.description")}
        />
      </RespondentShell>
    );
  }

  if (sessionToken) {
    return (
      <SessionView
        info={info}
        linkToken={linkToken}
        sessionToken={sessionToken}
        onSessionLost={handleSessionLost}
      />
    );
  }

  const needsScreen = info.devices.some((d) => d.sources.includes("screen"));
  if (unsupported || isUnsupportedBrowser(readBrowserEnvironment(), needsScreen)) {
    return (
      <RespondentShell title={info.interview_title}>
        <MessageScreen
          icon={Laptop}
          tone="attention"
          title={t("unsupported.title")}
          description={t("unsupported.description")}
        />
      </RespondentShell>
    );
  }

  return (
    <RespondentShell title={info.interview_title} step="consent">
      <ConsentScreen
        interviewTitle={info.interview_title}
        consentVersion={info.consent_version}
        sources={wizardSteps(info.devices).map((step) => step.source)}
        checked={consentChecked}
        onCheckedChange={setConsentChecked}
        submitting={start.isPending}
        error={start.isError && !unsupported ? errorMessage(start.error) : null}
        onSubmit={() => start.mutate()}
      />
    </RespondentShell>
  );
}
