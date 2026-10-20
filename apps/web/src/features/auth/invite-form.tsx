"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { authAcceptInvite, authInviteInfo } from "@/api/generated/sdk.gen";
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
import { Skeleton } from "@/components/ui/skeleton";
import { useSetMe } from "@/features/auth/queries";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";

const PASSWORD_MIN = 10;

export function InviteForm({ token }: { token: string }) {
  const t = useTranslations("auth.invite");
  const tv = useTranslations("validation");
  const router = useRouter();
  const setMe = useSetMe();
  const errorMessage = useApiErrorMessage();

  const invite = useQuery({
    queryKey: ["invite", token],
    queryFn: async () => (await authInviteInfo({ path: { token }, throwOnError: true })).data,
  });

  const schema = useMemo(
    () =>
      z.object({
        email: z
          .string()
          .min(1, tv("required"))
          .pipe(z.email(tv("email"))),
        display_name: z.string().trim().min(1, tv("required")),
        password: z.string().min(PASSWORD_MIN, tv("passwordMin", { min: PASSWORD_MIN })),
      }),
    [tv],
  );
  type Values = z.infer<typeof schema>;

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", display_name: "", password: "" },
  });

  const accept = useMutation({
    mutationFn: async (values: Values) =>
      (await authAcceptInvite({ body: { ...values, token }, throwOnError: true })).data,
    onSuccess: (me) => {
      setMe(me);
      router.replace("/");
    },
  });

  if (invite.isPending) return <Skeleton className="h-80 w-full max-w-sm" />;

  if (invite.isError) {
    return (
      <Card className="w-full max-w-sm border-0 bg-transparent py-0 shadow-none">
        <CardHeader>
          <CardTitle className="text-2xl tracking-tight">{t("title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorMessage(invite.error)}</AlertDescription>
          </Alert>
          <Button asChild variant="outline">
            <Link href="/login">{t("toLogin")}</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-sm border-0 bg-transparent py-0 shadow-none">
      <CardHeader>
        <CardTitle className="text-2xl tracking-tight">{t("title")}</CardTitle>
        <CardDescription>{t("description", { workspace: invite.data.workspace_name })}</CardDescription>
      </CardHeader>
      <CardContent>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => accept.mutate(values))}
            className="flex flex-col gap-4"
            noValidate
          >
            {accept.isError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{errorMessage(accept.error)}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("email")}</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="username" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="display_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("displayName")}</FormLabel>
                  <FormControl>
                    <Input autoComplete="name" {...field} />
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
                    <Input type="password" autoComplete="new-password" {...field} />
                  </FormControl>
                  <FormDescription>{t("passwordHint")}</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" disabled={accept.isPending}>
              {accept.isPending ? t("submitting") : t("submit")}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}
