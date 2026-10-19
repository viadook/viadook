"use client";

import { type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

type Props = {
  archived: boolean;
  archive: () => Promise<unknown>;
  unarchive: () => Promise<unknown>;
  /** Что перечитать после смены состояния. */
  invalidate: QueryKey[];
  /** Подписи из пространства имён вида `clients.archive` (title, warning, confirm, archive, restore, archived, restored). */
  namespace: string;
  size?: "default" | "sm";
};

/** «В архив» (с подтверждением) и «Вернуть»; показывать только администратору. */
export function ArchiveButton({
  archived,
  archive,
  unarchive,
  invalidate,
  namespace,
  size = "default",
}: Props) {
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
  });

  return (
    <>
      <Button
        variant="outline"
        size={size}
        disabled={toggle.isPending}
        onClick={() => {
          toggle.reset();
          if (archived) toggle.mutate();
          else setOpen(true);
        }}
      >
        {archived ? t("restore") : t("archive")}
      </Button>
      {archived && toggle.isError && (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(toggle.error)}
        </p>
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("title")}
        description={t("warning")}
        confirmLabel={t("confirm")}
        pending={toggle.isPending}
        error={toggle.isError ? errorMessage(toggle.error) : null}
        onConfirm={() => toggle.mutate()}
        destructive
      />
    </>
  );
}
