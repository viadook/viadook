"use client";

import { type NameDescription, NameDescriptionForm } from "@/components/name-description-form";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  initial?: NameDescription;
  onSubmit: (values: NameDescription) => Promise<unknown>;
};

/** Диалог с полями «название» и «описание» — для клиентов и проектов (создание и правка). */
export function NameDescriptionDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  initial,
  onSubmit,
}: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        {/* Содержимое диалога создаётся при открытии, поэтому форма всегда стартует с актуальных значений */}
        <NameDescriptionForm
          initial={initial}
          submitLabel={submitLabel}
          onSubmit={onSubmit}
          onDone={() => onOpenChange(false)}
          onCancel={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
