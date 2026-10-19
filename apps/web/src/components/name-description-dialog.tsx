"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

export const MAX_NAME_LENGTH = 200;

export type NameDescription = { name: string; description: string | null };

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  initial?: { name: string; description: string | null };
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
  const t = useTranslations("common");
  const tv = useTranslations("validation");
  const errorMessage = useApiErrorMessage();

  const schema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, tv("required"))
          .max(MAX_NAME_LENGTH, tv("maxLength", { max: MAX_NAME_LENGTH })),
        description: z.string(),
      }),
    [tv],
  );
  type Values = z.infer<typeof schema>;

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: initial?.name ?? "", description: initial?.description ?? "" },
  });

  const save = useMutation({
    mutationFn: (values: Values) =>
      onSubmit({ name: values.name.trim(), description: values.description.trim() || null }),
    onSuccess: () => onOpenChange(false),
  });

  // При каждом открытии начинаем с актуальных значений и без прошлой ошибки.
  const { reset: resetForm } = form;
  const { reset: resetMutation } = save;
  useEffect(() => {
    if (open) {
      resetForm({ name: initial?.name ?? "", description: initial?.description ?? "" });
      resetMutation();
    }
  }, [open, initial?.name, initial?.description, resetForm, resetMutation]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => save.mutate(values))}
            className="flex flex-col gap-4"
            noValidate
          >
            {save.isError && (
              <Alert variant="destructive">
                <AlertDescription>{errorMessage(save.error)}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("name")}</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("descriptionLabel")}</FormLabel>
                  <FormControl>
                    <Textarea {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={save.isPending}>
                {submitLabel}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
