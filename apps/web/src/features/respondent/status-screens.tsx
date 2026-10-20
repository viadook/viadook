"use client";

import { Check, CircleCheck, Pause } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Source, SourceOut } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { lossReasonKey } from "@/features/livekit/reasons";
import type { EnableFailure } from "@/features/livekit/sources";
import { cn } from "@/lib/utils";
import { sourcesToRestore } from "./wizard";

/** Три строки «Камера / Микрофон / Экран — включено» по данным сервера. */
export function SourceStatusList({
  sources,
  sourceOf,
  compact = false,
}: {
  sources: Source[];
  sourceOf: (source: Source) => SourceOut;
  compact?: boolean;
}) {
  const t = useTranslations("respondent");
  return (
    <ul className={cn("flex w-full gap-2", compact ? "flex-wrap justify-center" : "flex-col")}>
      {sources.map((source) => {
        const server = sourceOf(source);
        const live = server.state === "live";
        return (
          <li
            key={source}
            data-testid={`source-card-${source}`}
            data-state={server.state}
            className={cn(
              "flex items-center gap-2 text-sm",
              compact ? "rounded-full border px-3 py-1" : "rounded-lg border bg-card px-4 py-3",
            )}
          >
            <SourceIcon source={source} className="text-muted-foreground" />
            <span className={cn("font-medium", !compact && "flex-1")}>{t(`sourceName.${source}`)}</span>
            <span
              className={cn(
                "inline-flex items-center gap-1.5",
                live ? "text-status-live" : "text-destructive",
              )}
            >
              {live ? <Check aria-hidden="true" className="size-4" /> : null}
              {live ? t("wizard.on") : t("wizard.lost")}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

interface ReadyProps {
  sources: Source[];
  sourceOf: (source: Source) => SourceOut;
  preview: React.ReactNode;
  audio: React.ReactNode;
}

/** Всё включено, интервью ещё не началось: спокойная карточка и напоминание не закрывать страницу. */
export function ReadyCard({ sources, sourceOf, preview, audio }: ReadyProps) {
  const t = useTranslations("respondent.wizard.ready");
  return (
    <section className="flex flex-col items-center gap-5 rounded-lg border bg-card px-6 py-8 text-center">
      <span
        aria-hidden="true"
        className="flex size-14 items-center justify-center rounded-full bg-status-live-soft text-status-live"
      >
        <CircleCheck className="size-7" />
      </span>
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold text-balance">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>
      <SourceStatusList sources={sources} sourceOf={sourceOf} />
      {preview}
      <Alert className="text-left">
        <AlertDescription>{t("warning")}</AlertDescription>
      </Alert>
      {audio}
    </section>
  );
}

/** Идёт интервью: минимум элементов — статус записи, превью, три источника, подсказка про голос. */
export function RunningCard({ sources, sourceOf, preview, audio }: ReadyProps) {
  const t = useTranslations("respondent.running");
  return (
    <section className="flex flex-col items-center gap-5 rounded-lg border bg-card px-6 py-8 text-center">
      <div className="flex flex-col items-center gap-2">
        <span className="inline-flex items-center gap-2 rounded-full bg-status-live-soft px-3 py-1 text-sm font-medium">
          <span aria-hidden="true" className="size-2.5 rounded-full bg-record" />
          {t("badge")}
        </span>
        <h1 className="text-xl font-semibold">{t("title")}</h1>
      </div>
      {preview}
      <SourceStatusList sources={sources} sourceOf={sourceOf} compact />
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      {audio}
    </section>
  );
}

interface PausePanelProps {
  sources: SourceOut[];
  lostFromPause: { source: Source; reason?: string | null }[];
  connected: boolean;
  pending: Partial<Record<Source, boolean>>;
  failures: Partial<Record<Source, EnableFailure>>;
  onEnable: (source: Source) => void;
  audio: React.ReactNode;
}

/** Пауза: янтарная панель на весь экран, причина человеческим языком и крупная кнопка для каждого потерянного источника. */
export function PausePanel({
  sources,
  lostFromPause,
  connected,
  pending,
  failures,
  onEnable,
  audio,
}: PausePanelProps) {
  const t = useTranslations("respondent");
  const lost = sourcesToRestore(sources);
  return (
    <div
      role="alert"
      data-testid="pause-banner"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-status-paused-soft p-4"
    >
      <div className="flex w-full max-w-140 flex-col gap-6 py-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden="true"
            className="flex size-14 items-center justify-center rounded-full border-2 border-status-paused bg-card"
          >
            <Pause className="size-7" />
          </span>
          <h1 className="text-2xl font-semibold text-foreground">{t("paused.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("paused.description")}</p>
        </div>
        <ul className="flex flex-col gap-3">
          {lost.map((item) => {
            const reason = lossReasonKey(
              item.reason ?? lostFromPause.find((entry) => entry.source === item.source)?.reason,
            );
            const failure = failures[item.source];
            return (
              <li
                key={item.source}
                data-testid={`pause-source-${item.source}`}
                className="flex flex-col gap-3 rounded-lg border-2 border-status-paused bg-card p-4"
              >
                <p className="flex items-center gap-2 text-base font-medium">
                  <SourceIcon source={item.source} className="size-5" />
                  {t(`reason.${reason}`, { source: item.source })}
                </p>
                <Button
                  size="lg"
                  className="w-full"
                  onClick={() => onEnable(item.source)}
                  disabled={!connected || Boolean(pending[item.source])}
                >
                  {t("paused.resume", { source: t(`sourceName.${item.source}`) })}
                </Button>
                {failure ? (
                  <p role="alert" className="text-sm text-destructive">
                    {t(`enableError.${failure}`)}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="text-center text-sm text-muted-foreground">{t("paused.auto")}</p>
        {audio}
      </div>
    </div>
  );
}
