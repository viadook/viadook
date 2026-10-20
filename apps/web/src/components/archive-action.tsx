"use client";

import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

type Options = {
  archived: boolean;
  archive: () => Promise<unknown>;
  unarchive: () => Promise<unknown>;
  /** Что перечитать после смены состояния. */
  invalidate: QueryKey[];
  /** Подписи из пространства имён вида `clients.archive` (title, warning, confirm, archive, restore, archivedToast, restored). */
  namespace: string;
};

/**
 * «В архив» (с подтверждением) и «Вернуть из архива» (сразу). Возвращает подпись пункта меню, обработчик
 * и диалог подтверждения, который нужно вывести рядом с меню (вне `DropdownMenuContent`).
 */
export function useArchiveAction({ archived, archive, unarchive, invalidate, namespace }: Options) {
  const t = useTranslations(namespace);
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const [open, setOpen] = useState(false);

  const toggle = useMutation({
    mutationFn: () => (archived ? unarchive() : archive()),
    onSuccess: async () => {
      setOpen(false);
      toast.success(archived ? t("restored") : t("archivedToast"));
      await Promise.all(invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
    onError: (error) => {
      // Ошибку при подтверждении показывает диалог; при возврате из архива диалога нет — сообщаем тостом
      if (archived) toast.error(errorMessage(error));
    },
  });

  const dialog = (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={t("title")}
      description={t("warning")}
      confirmLabel={t("confirm")}
      pending={toggle.isPending}
      error={!archived && toggle.isError ? errorMessage(toggle.error) : null}
      onConfirm={() => toggle.mutate()}
      destructive
    />
  );

  return {
    label: archived ? t("restore") : t("archive"),
    pending: toggle.isPending,
    start: () => {
      toggle.reset();
      if (archived) toggle.mutate();
      else setOpen(true);
    },
    dialog,
  };
}
