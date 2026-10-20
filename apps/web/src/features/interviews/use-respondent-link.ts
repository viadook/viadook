import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import type { InterviewDetail, RespondentLinkIssued } from "@/api/generated/types.gen";
import { interviewsApi, interviewsKey } from "@/features/interviews/queries";

export type LinkConfirm = "reissue" | "revoke" | null;

/**
 * Состояние ссылки для респондента: выпуск, отзыв и только что выпущенный URL (показывается один раз).
 * Поднято в карточку интервью, чтобы «Подготовка» и «Ссылка для респондента» работали с одним состоянием.
 */
export function useRespondentLink(interview: InterviewDetail) {
  const t = useTranslations("interviews.link");
  const queryClient = useQueryClient();
  const [issued, setIssued] = useState<RespondentLinkIssued | null>(null);
  const [confirm, setConfirm] = useState<LinkConfirm>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: interviewsKey });

  const issue = useMutation({
    mutationFn: () => interviewsApi.issueLink(interview.id),
    onSuccess: async (result) => {
      setIssued(result);
      setConfirm(null);
      toast.success(t("issued"));
      await refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: () => interviewsApi.revokeLink(interview.id),
    onSuccess: async () => {
      setIssued(null);
      setConfirm(null);
      toast.success(t("revoked"));
      await refresh();
    },
  });

  return {
    info: interview.respondent_link,
    issued,
    issue,
    revoke,
    confirm,
    openConfirm: (next: Exclude<LinkConfirm, null>) => {
      issue.reset();
      revoke.reset();
      setConfirm(next);
    },
    closeConfirm: () => {
      setConfirm(null);
      issue.reset();
      revoke.reset();
    },
    /** Для завершённого и архивного интервью ссылку выпустить нельзя. */
    closed: interview.status === "finished" || interview.archived_at !== null,
  };
}

export type RespondentLinkController = ReturnType<typeof useRespondentLink>;
