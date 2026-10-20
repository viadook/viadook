import type { InterviewStatus, InterviewSummary } from "@/api/generated/types.gen";

export type ListTab = "active" | "planned" | "finished" | "all";

export const LIST_TABS: ListTab[] = ["active", "planned", "finished", "all"];

/** Какие статусы входят во вкладку; `null` — без фильтра по статусу. */
export const TAB_STATUSES: Record<ListTab, InterviewStatus[] | null> = {
  active: ["waiting", "running", "paused"],
  planned: ["planned"],
  finished: ["finished"],
  all: null,
};

/** Вкладка по умолчанию: «Идут сейчас», если есть активные, иначе «Запланированы», иначе «Все». */
export function pickDefaultTab(summary: InterviewSummary): ListTab {
  if (summary.active > 0) return "active";
  if (summary.planned > 0) return "planned";
  return "all";
}

/** Счётчик вкладки; у «Все» — сумма (статусы не пересекаются, архивные не считаются). */
export function tabCount(summary: InterviewSummary, tab: ListTab): number {
  if (tab === "all") return summary.active + summary.planned + summary.finished;
  return summary[tab];
}
