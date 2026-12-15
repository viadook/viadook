"use client";

import { Eye, MessageSquare, Monitor, Smile } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import type { InsightReport } from "@/api/generated/types.gen";
import { cn } from "@/lib/utils";
import { getTrackValues } from "./tracks";

function finite(values: Array<number | null> | null): number[] {
  if (!values) return [];
  return values.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
}

function mean(nums: number[]): number | null {
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

type Tone = "calm" | "attention" | "muted";

type SummaryItem = {
  key: "speech" | "gaze" | "mimicry" | "screen";
  icon: typeof MessageSquare;
  tone: Tone;
  headline: string;
  details: string;
};

/**
 * Человекопонятная сводка по всем дорожкам признаков: переводит сырые ряды (дБ, °/с, blendshapes, dHash)
 * в 4 короткие карточки на обычном русском языке без «чёрного ящика».
 */
export function HumanSummary({ report }: { report: InsightReport }) {
  const t = useTranslations("analysis.humanSummary");

  const items = useMemo<SummaryItem[]>(() => {
    const speech = finite(getTrackValues(report, "speech_respondent"));
    const rate = finite(getTrackValues(report, "voice_speech_rate"));
    const stall = finite(getTrackValues(report, "hesitation_stall"));

    const facePresence = finite(getTrackValues(report, "face_presence"));
    const gazeOff = finite(getTrackValues(report, "face_gaze_off"));
    const blinks = finite(getTrackValues(report, "face_blink_rate"));

    const headMotion = finite(getTrackValues(report, "face_head_motion"));
    const brow = finite(getTrackValues(report, "face_brow_tension"));
    const smile = finite(getTrackValues(report, "face_smile"));

    const screenAct = finite(getTrackValues(report, "screen_activity"));
    const revisits = report.series.events?.screen_revisits?.length ?? 0;
    const bursts = report.series.events?.screen_bursts?.length ?? 0;

    // 1. Речь и темп
    const speechShare = mean(speech);
    const medRate = median(rate);
    const stallSec = stall.filter((v) => v >= 0.4).length;
    let speechItem: SummaryItem;
    if (speechShare === null) {
      speechItem = {
        key: "speech",
        icon: MessageSquare,
        tone: "muted",
        headline: t("noData"),
        details: t("speechNoData"),
      };
    } else {
      const rateLabel =
        medRate === null
          ? t("speechNormal")
          : medRate > 5.2
            ? t("speechFast")
            : medRate < 3.0
              ? t("speechSlow")
              : t("speechNormal");
      speechItem = {
        key: "speech",
        icon: MessageSquare,
        tone: stallSec >= 15 ? "attention" : "calm",
        headline: rateLabel,
        details: t("speechDetails", {
          share: Math.round(speechShare * 100),
          rate: medRate !== null ? medRate.toFixed(1).replace(".", ",") : "—",
          stall: stallSec,
        }),
      };
    }

    // 2. Внимание и взгляд
    const presMean = mean(facePresence);
    const gazeMean = mean(gazeOff);
    const blinkMean = mean(blinks);
    let gazeItem: SummaryItem;
    if (presMean === null || gazeMean === null) {
      gazeItem = {
        key: "gaze",
        icon: Eye,
        tone: "muted",
        headline: t("noData"),
        details: t("faceNoData"),
      };
    } else {
      const onScreenPct = Math.round((1 - gazeMean) * 100);
      const blinksPerMin = blinkMean !== null ? Math.round(blinkMean * 60) : 0;
      gazeItem = {
        key: "gaze",
        icon: Eye,
        tone: gazeMean >= 0.1 ? "attention" : "calm",
        headline: gazeMean >= 0.1 ? t("gazeDistracted") : t("gazeFocused"),
        details: t("gazeDetails", {
          presence: Math.round(presMean * 100),
          onScreen: onScreenPct,
          blinks: blinksPerMin,
        }),
      };
    }

    // 3. Мимика и голова
    const headMed = median(headMotion);
    const browMax = brow.length > 0 ? Math.max(...brow) : null;
    const smileMax = smile.length > 0 ? Math.max(...smile) : null;
    let mimicryItem: SummaryItem;
    if (headMed === null || browMax === null) {
      mimicryItem = {
        key: "mimicry",
        icon: Smile,
        tone: "muted",
        headline: t("noData"),
        details: t("faceNoData"),
      };
    } else {
      const tense = browMax >= 0.25 || headMed >= 15;
      mimicryItem = {
        key: "mimicry",
        icon: Smile,
        tone: tense ? "attention" : "calm",
        headline: tense ? t("mimicryTense") : t("mimicryCalm"),
        details: t("mimicryDetails", {
          head: headMed.toFixed(1).replace(".", ","),
          brow: Math.round(browMax * 100),
          smile: smileMax !== null ? Math.round(smileMax * 100) : 0,
        }),
      };
    }

    // 4. Работа с экраном
    let screenItem: SummaryItem;
    if (screenAct.length === 0) {
      screenItem = {
        key: "screen",
        icon: Monitor,
        tone: "muted",
        headline: t("noData"),
        details: t("screenNoData"),
      };
    } else {
      const idlePct = Math.round((screenAct.filter((v) => v < 0.003).length / screenAct.length) * 100);
      screenItem = {
        key: "screen",
        icon: Monitor,
        tone: revisits >= 3 ? "attention" : "calm",
        headline: revisits >= 2 ? t("screenRevisits") : t("screenSmooth"),
        details: t("screenDetails", {
          bursts,
          revisits,
          idle: idlePct,
        }),
      };
    }

    return [speechItem, gazeItem, mimicryItem, screenItem];
  }, [report, t]);

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="human-summary">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div key={item.key} className="flex flex-col gap-1.5 rounded-lg border bg-muted/20 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium text-muted-foreground">
                <Icon aria-hidden="true" className="size-3.5" />
                {t(`card.${item.key}`)}
              </span>
              <span
                className={cn(
                  "inline-block size-2 rounded-full",
                  item.tone === "calm" && "bg-emerald-500",
                  item.tone === "attention" && "bg-amber-500",
                  item.tone === "muted" && "bg-muted-foreground/40",
                )}
              />
            </div>
            <p className="text-sm font-semibold text-foreground">{item.headline}</p>
            <p className="leading-relaxed text-muted-foreground">{item.details}</p>
          </div>
        );
      })}
    </div>
  );
}
