import type { InterviewDetail } from "@/api/generated/types.gen";

export type PreparationItem =
  | { id: "script"; done: boolean; stageCount: number }
  | { id: "profile"; done: true }
  | { id: "link"; done: boolean; state: "none" | "active" | "expired"; expiresAt: string | null };

/** Чек-лист «Подготовка»: что осталось сделать до открытия комнаты. */
export function preparationItems(
  interview: Pick<InterviewDetail, "stages" | "respondent_link">,
): PreparationItem[] {
  const link = interview.respondent_link;
  const linkState = link === null ? "none" : link.expired ? "expired" : "active";
  return [
    { id: "script", done: interview.stages.length > 0, stageCount: interview.stages.length },
    { id: "profile", done: true },
    { id: "link", done: linkState === "active", state: linkState, expiresAt: link?.expires_at ?? null },
  ];
}
