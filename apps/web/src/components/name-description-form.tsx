"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

export const MAX_NAME_LENGTH = 200;

export type NameDescription = { name: string; description: string | null };

type Props = {
  /** Текущие значения при правке; без них — форма создания. */
  initial?: NameDescription;
  submitLabel: string;
  onSubmit: (values: NameDescription) => Promise<unknown>;
  /** Вызывается после успешного сохранения. */
  onDone?: () => void;
  /** Если задано, рядом с «Сохранить» появляется «Отмена». */
  onCancel?: () => void;
  disabled?: boolean;
};

/**
 * Поля «название» и «описание» клиента или проекта. При правке (`initial`) кнопка сохранения
 * доступна, только когда есть изменения.
 */
export function NameDescriptionForm({ initial, submitLabel, onSubmit, onDone, onCancel, disabled }: Props) {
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
    onSuccess: () => onDone?.(),
  });

  const unchanged = initial !== undefined && !form.formState.isDirty;

  return (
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
                <Input autoComplete="off" disabled={disabled} {...field} />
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
                <Textarea disabled={disabled} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <div className="flex justify-end gap-2">
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t("cancel")}
            </Button>
          )}
          {!disabled && (
            <Button type="submit" disabled={save.isPending || unchanged}>
              {submitLabel}
            </Button>
          )}
        </div>
      </form>
    </Form>
  );
}
