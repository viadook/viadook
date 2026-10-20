"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Source, SourceOut } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Button } from "@/components/ui/button";
import type { EnableFailure } from "@/features/livekit/sources";
import { cn } from "@/lib/utils";
import { activeStepIndex, type WizardStep } from "./wizard";

interface CheckStepsProps {
  steps: WizardStep[];
  /** Состояние по данным сервера: «Включено» только оттуда. */
  sourceOf: (source: Source) => SourceOut;
  pending: Partial<Record<Source, boolean>>;
  failures: Partial<Record<Source, EnableFailure>>;
  tried: Partial<Record<Source, boolean>>;
  /** Подключение к комнате ещё не готово — включать пока нельзя. */
  disabled: boolean;
  onEnable: (source: Source) => void;
}

/** Проверка источников по одному шагу: текущий — крупной карточкой, готовые — строками с галочкой, дальше — серые. */
export function CheckSteps({
  steps,
  sourceOf,
  pending,
  failures,
  tried,
  disabled,
  onEnable,
}: CheckStepsProps) {
  const states = steps.map((step) => sourceOf(step.source).state);
  const active = activeStepIndex(states);

  return (
    <ol className="flex flex-col gap-3">
      {steps.map((step, index) => {
        const server = sourceOf(step.source);
        if (server.state === "live") return <DoneRow key={step.source} source={step.source} />;
        if (index === active) {
          return (
            <ActiveStep
              key={step.source}
              step={step}
              total={steps.length}
              server={server}
              pending={Boolean(pending[step.source])}
              failure={failures[step.source]}
              tried={Boolean(tried[step.source])}
              disabled={disabled}
              onEnable={() => onEnable(step.source)}
            />
          );
        }
        return <UpcomingRow key={step.source} source={step.source} server={server} />;
      })}
    </ol>
  );
}

function DoneRow({ source }: { source: Source }) {
  const t = useTranslations("respondent");
  return (
    <li
      data-testid={`source-card-${source}`}
      data-state="live"
      className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      <SourceIcon source={source} className="text-muted-foreground" />
      <span className="flex-1 font-medium">{t(`sourceName.${source}`)}</span>
      <span className="inline-flex items-center gap-1.5 font-medium text-status-live">
        <Check aria-hidden="true" className="size-4" />
        {t("wizard.on")}
      </span>
    </li>
  );
}

function UpcomingRow({ source, server }: { source: Source; server: SourceOut }) {
  const t = useTranslations("respondent");
  return (
    <li
      data-testid={`source-card-${source}`}
      data-state={server.state}
      className="flex items-center gap-3 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground"
    >
      <SourceIcon source={source} />
      <span className="flex-1">{t(`sourceName.${source}`)}</span>
      <span>{t("wizard.next")}</span>
    </li>
  );
}

function ActiveStep({
  step,
  total,
  server,
  pending,
  failure,
  tried,
  disabled,
  onEnable,
}: {
  step: WizardStep;
  total: number;
  server: SourceOut;
  pending: boolean;
  failure?: EnableFailure;
  tried: boolean;
  disabled: boolean;
  onEnable: () => void;
}) {
  const t = useTranslations("respondent");
  const waitingServer = tried && !pending && !failure;
  return (
    <li
      data-testid={`source-card-${step.source}`}
      data-state={server.state}
      className="flex flex-col gap-4 rounded-lg border-2 border-primary bg-card p-5"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground"
        >
          <SourceIcon source={step.source} className="size-6" />
        </span>
        <h2 className="text-lg leading-snug font-semibold">
          {t("wizard.step", {
            number: step.number,
            total,
            source: t(`sourceAccusative.${step.source}`),
          })}
        </h2>
      </div>
      <p className="text-sm text-muted-foreground">{t(`hint.${step.source}`)}</p>
      <Button size="lg" className="w-full" onClick={onEnable} disabled={disabled || pending}>
        {pending ? t("wizard.enabling") : t(`wizard.enable.${step.source}`)}
      </Button>
      {waitingServer ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("wizard.waitingServer")}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className={cn("rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive")}>
          {t(`enableError.${failure}`)}
        </p>
      ) : null}
    </li>
  );
}
