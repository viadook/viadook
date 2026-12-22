"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { authLogin } from "@/api/generated/sdk.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useSetMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

type LoginFormProps = {
  initialEmail?: string;
  initialPassword?: string;
};

export function LoginForm({ initialEmail = "", initialPassword = "" }: LoginFormProps = {}) {
  const t = useTranslations("auth.login");
  const tv = useTranslations("validation");
  const router = useRouter();
  const setMe = useSetMe();
  const errorMessage = useApiErrorMessage();

  const schema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, tv("required"))
          .pipe(z.email(tv("email"))),
        password: z.string().min(1, tv("required")),
      }),
    [tv],
  );
  type Values = z.infer<typeof schema>;

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: initialEmail, password: initialPassword },
  });

  const login = useMutation({
    mutationFn: async (values: Values) => (await authLogin({ body: values, throwOnError: true })).data,
    onSuccess: (me) => {
      setMe(me);
      router.replace("/");
    },
  });

  const autoLogin = useRef(Boolean(initialEmail && initialPassword));
  const initialCredentials = useRef({ email: initialEmail, password: initialPassword });

  useEffect(() => {
    if (!autoLogin.current) return;
    autoLogin.current = false;
    // Пароль не должен оставаться в адресной строке и истории после входа по ссылке.
    window.history.replaceState(null, "", window.location.pathname);
    login.mutate(initialCredentials.current);
  }, [login]);

  return (
    <Card className="w-full max-w-sm border-0 bg-transparent py-0 shadow-none">
      <CardHeader>
        <CardTitle className="text-2xl tracking-tight">{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => login.mutate(values))}
            className="flex flex-col gap-4"
            noValidate
          >
            {login.isError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{errorMessage(login.error)}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("email")}</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="username" spellCheck={false} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("password")}</FormLabel>
                  <FormControl>
                    <Input type="password" autoComplete="current-password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" disabled={login.isPending}>
              {login.isPending ? t("submitting") : t("submit")}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
