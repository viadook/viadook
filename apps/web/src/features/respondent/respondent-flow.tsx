"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { createSession, fetchLinkInfo, linkInfoQueryKey } from "./respondent-api";
import { MessageScreen } from "./screens";
import { clearSessionToken, readSessionToken, saveSessionToken } from "./session-store";
import { SessionView } from "./session-view";
import { useRespondentErrorMessage } from "./use-respondent-error";
import { isUnsupportedBrowser, pickDevice, readBrowserEnvironment } from "./wizard";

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
      return <MessageScreen title={t("linkExpired.title")} description={t("linkExpired.description")} />;
    }
    if (error instanceof ApiError && error.code === "link_invalid") {
      return <MessageScreen title={t("linkInvalid.title")} description={t("linkInvalid.description")} />;
    }
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription className="flex flex-col gap-3">
          {errorMessage(error)}
          <Button variant="outline" size="sm" className="w-fit" onClick={() => linkQuery.refetch()}>
            {tc("retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (!info || sessionToken === undefined) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <p className="sr-only">{t("loading")}</p>
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (info.status === "finished") {
    return <MessageScreen title={t("finished.title")} description={t("finished.description")} />;
  }

  if (sessionToken) {
    return <SessionView info={info} sessionToken={sessionToken} onSessionLost={handleSessionLost} />;
  }

  const needsScreen = info.devices.some((d) => d.sources.includes("screen"));
  if (unsupported || isUnsupportedBrowser(readBrowserEnvironment(), needsScreen)) {
    return <MessageScreen title={t("unsupported.title")} description={t("unsupported.description")} />;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl" role="heading" aria-level={1}>
          {t("consent.title")}
        </CardTitle>
        <CardDescription>{t("consent.intro", { title: info.interview_title })}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed">{t("consent.text")}</p>
        <p className="text-xs text-muted-foreground">
          {t("consent.version", { version: info.consent_version })}
        </p>
        <div className="flex items-start gap-3">
          <Checkbox
            id="consent"
            checked={consentChecked}
            onCheckedChange={(value) => setConsentChecked(value === true)}
          />
          <Label htmlFor="consent" className="leading-snug">
            {t("consent.checkbox")}
          </Label>
        </div>
        {start.isError && !unsupported ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorMessage(start.error)}</AlertDescription>
          </Alert>
        ) : null}
        <Button
          className="w-fit"
          disabled={!consentChecked || start.isPending}
          onClick={() => start.mutate()}
        >
          {start.isPending ? t("consent.submitting") : t("consent.submit")}
        </Button>
      </CardContent>
    </Card>
  );
}
