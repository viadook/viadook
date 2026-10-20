"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { authChangePassword } from "@/api/generated/sdk.gen";
import { LogoMark } from "@/components/brand";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { meQueryKey } from "@/lib/query-client";

/**
 * Первый вход с временным паролем: до смены пароля ничего другого не открывается (это проверяет и сервер).
 * После сохранения обновляем «меня» — оболочка пускает дальше.
 */
export function ChangePasswordForm({ onLogout }: { onLogout: () => void }) {
  const t = useTranslations("auth.changePassword");
  const tv = useTranslations("validation");
  const tl = useTranslations("auth");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();

  const schema = useMemo(
    () =>
      z
        .object({
          current: z.string().min(1, tv("required")),
          next: z
            .string()
            .min(10, tv("passwordMin", { min: 10 }))
            .max(200, tv("maxLength", { max: 200 })),
          confirm: z.string().min(1, tv("required")),
        })
        .refine((values) => values.next === values.confirm, { path: ["confirm"], message: t("mismatch") }),
    [tv, t],
  );
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { current: "", next: "", confirm: "" },
  });

  const save = useMutation({
    mutationFn: (values: Values) =>
      authChangePassword({
        body: { current_password: values.current, new_password: values.next },
        throwOnError: true,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQueryKey }),
  });

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-2 flex items-center gap-3">
            <LogoMark className="size-10" />
          </div>
          <CardTitle role="heading" aria-level={1} className="text-xl">
            {t("title")}
          </CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form
              noValidate
              className="flex flex-col gap-4"
              onSubmit={form.handleSubmit((values) => save.mutate(values))}
            >
              {save.isError ? (
                <Alert variant="destructive" role="alert">
                  <AlertDescription>{errorMessage(save.error)}</AlertDescription>
                </Alert>
              ) : null}
              <FormField
                control={form.control}
                name="current"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("current")}</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="current-password" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="next"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("new")}</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="new-password" {...field} />
                    </FormControl>
                    <FormDescription>{t("newHint")}</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="confirm"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("confirm")}</FormLabel>
                    <FormControl>
                      <Input type="password" autoComplete="new-password" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex items-center justify-between gap-3">
                <Button type="button" variant="ghost" onClick={onLogout}>
                  {tl("logout")}
                </Button>
                <Button type="submit" disabled={save.isPending}>
                  {save.isPending ? t("submitting") : t("submit")}
                </Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </main>
  );
}
