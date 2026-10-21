import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { Level } from "./model";

const TONES: Record<Level, { pill: string; dot: string; bar: string }> = {
  usual: { pill: "bg-status-live-soft", dot: "bg-status-live", bar: "bg-status-live" },
  raised: { pill: "bg-status-paused-soft", dot: "bg-status-paused", bar: "bg-status-paused" },
  high: { pill: "bg-destructive/10", dot: "bg-destructive", bar: "bg-destructive" },
};

export function levelBarClass(level: Level | null): string {
  return level ? TONES[level].bar : "bg-muted-foreground/40";
}

/** Уровень затруднений словом и цветом: цвет не единственный носитель смысла (DESIGN.md). */
export function LevelPill({ level, className }: { level: Level; className?: string }) {
  const t = useTranslations("analysis.level");
  const tone = TONES[level];
  return (
    <span
      className={cn(
        "inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-foreground",
        tone.pill,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-2 rounded-full", tone.dot)} />
      {t(level)}
    </span>
  );
}
