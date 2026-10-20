"use client";

import { useTranslations } from "next-intl";
import type { Source } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

interface ConsentScreenProps {
  interviewTitle: string;
  consentVersion: string;
  /** Что запишем — источники из профиля устройства респондента. */
  sources: Source[];
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  submitting: boolean;
  error: string | null;
  onSubmit: () => void;
}

/** Согласие: что мы запишем и зачем (по пунктам), флажок и одна главная кнопка. */
export function ConsentScreen({
  interviewTitle,
  consentVersion,
  sources,
  checked,
  onCheckedChange,
  submitting,
  error,
  onSubmit,
}: ConsentScreenProps) {
  const t = useTranslations("respondent.consent");
  return (
    <section className="flex flex-col gap-6 rounded-lg border bg-card p-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold text-balance">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("intro", { title: interviewTitle })}</p>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t("recordTitle")}</h2>
        <ul className="flex flex-col gap-3">
          {sources.map((source) => (
            <li key={source} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground"
              >
                <SourceIcon source={source} className="size-4" />
              </span>
              <p className="text-sm">
                <span className="font-medium">{t(`items.${source}.title`)}</span>
                <span className="text-muted-foreground"> — {t(`items.${source}.text`)}</span>
              </p>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{t("note")}</p>
        <p className="text-xs text-muted-foreground">{t("version", { version: consentVersion })}</p>
      </div>

      <div className="flex items-start gap-3">
        <Checkbox
          id="consent"
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        <Label htmlFor="consent" className="leading-snug">
          {t("checkbox")}
        </Label>
      </div>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <Button size="lg" className="w-full" disabled={!checked || submitting} onClick={onSubmit}>
        {submitting ? t("submitting") : t("submit")}
      </Button>
    </section>
  );
}
