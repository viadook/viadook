import { useTranslations } from "next-intl";
import type { MomentSignal } from "@/api/generated/types.gen";

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Подпись наблюдения по его виду и числам (отчёт хранит коды и числа, тексты живут здесь). */
export function useSignalText() {
  const t = useTranslations("analysis.signal");
  return (signal: MomentSignal): string => {
    const p = signal.params;
    const seconds = Math.max(
      1,
      Math.round(num(p.seconds) || (signal.end_offset_ms - signal.offset_ms) / 1000),
    );
    switch (signal.kind) {
      case "stall":
        return p.screen_idle === 0 ? t("stall_quiet", { seconds }) : t("stall", { seconds });
      case "slow_answer":
        return t("slow_answer", { latency: num(p.latency_s).toFixed(1).replace(".", ",") });
      case "trouble_phrase":
        return t("trouble_phrase", { phrase: String(p.phrase ?? "") });
      case "positive_phrase":
        return t("positive_phrase", { phrase: String(p.phrase ?? "") });
      case "backtrack":
        return t("backtrack", { count: Math.round(num(p.count)) });
      default:
        return t(signal.kind, { seconds });
    }
  };
}
