"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Source, SourceOut } from "@/api/generated/types.gen";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { EnableFailure } from "@/features/livekit/sources";

interface SourceCardProps {
  number: number;
  source: Source;
  server: SourceOut;
  pending: boolean;
  failure?: EnableFailure;
  /** Подключение к комнате ещё не готово — включать пока нельзя. */
  disabled: boolean;
  /** Нажали «Включить» (запрос разрешений делает браузер). */
  published: boolean;
  onEnable: () => void;
}

/** Карточка шага мастера: «Включено» — только по данным сервера (`state === 'live'`). */
export function SourceCard({
  number,
  source,
  server,
  pending,
  failure,
  disabled,
  published,
  onEnable,
}: SourceCardProps) {
  const t = useTranslations("respondent");
  const live = server.state === "live";
  const waitingServer = !live && published && !pending && !failure;
  return (
    <Card data-testid={`source-card-${source}`} data-state={server.state}>
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <CardTitle className="text-base">
          {t("wizard.step", { number, source: t(`sourceAccusative.${source}`) })}
        </CardTitle>
        {live ? (
          <Badge variant="outline" className="gap-1 text-status-live">
            <Check aria-hidden="true" className="size-3.5" />
            {t("wizard.on")}
          </Badge>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">{t(`hint.${source}`)}</p>
        {live ? null : (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={onEnable} disabled={disabled || pending}>
              {pending ? t("wizard.enabling") : t("wizard.enable")}
            </Button>
            {waitingServer ? (
              <span className="text-sm text-muted-foreground">{t("wizard.waitingServer")}</span>
            ) : null}
          </div>
        )}
        {failure ? (
          <p role="alert" className="text-sm text-destructive">
            {t(`enableError.${failure}`)}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
