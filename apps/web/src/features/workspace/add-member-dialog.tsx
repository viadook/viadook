"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { workspaceCreateMember } from "@/api/generated/sdk.gen";
import type { MemberCreated, Role } from "@/api/generated/types.gen";
import { CheckboxField } from "@/components/checkbox-field";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { useClientOptions } from "@/features/clients/queries";

const membersKey = ["workspace", "members"] as const;

/**
 * «Добавить интервьюера»: имя, почта, клиенты (чью команду пополняет человек). Пароль выдаёт система —
 * временный, он покажется один раз, а при первом входе человек задаст свой.
 */
export function AddMemberDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (member: MemberCreated) => void;
}) {
  const t = useTranslations("workspace.add");
  const tr = useTranslations("workspace.role");
  const tv = useTranslations("validation");
  const errorMessage = useApiErrorMessage();
  const queryClient = useQueryClient();
  const clients = useClientOptions();
  const [selected, setSelected] = useState<string[]>([]);

  const schema = useMemo(
    () =>
      z.object({
        display_name: z
          .string()
          .trim()
          .min(1, tv("required"))
          .max(200, tv("maxLength", { max: 200 })),
        email: z
          .string()
          .trim()
          .min(1, tv("required"))
          .regex(/^[^@\s]+@[^@\s]+$/, tv("email")),
        role: z.enum(["researcher", "admin"]),
      }),
    [tv],
  );
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { display_name: "", email: "", role: "researcher" },
  });
  const role = form.watch("role");

  const create = useMutation({
    mutationFn: async (values: Values) =>
      (
        await workspaceCreateMember({
          body: { ...values, client_ids: values.role === "admin" ? [] : selected },
          throwOnError: true,
        })
      ).data,
    onSuccess: async (member) => {
      await queryClient.invalidateQueries({ queryKey: membersKey });
      form.reset();
      setSelected([]);
      onOpenChange(false);
      onCreated(member);
    },
  });

  function close(next: boolean) {
    if (!next) {
      create.reset();
      form.reset();
      setSelected([]);
    }
    onOpenChange(next);
  }

  const options = clients.data ?? [];

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            noValidate
            className="flex flex-col gap-4"
            onSubmit={form.handleSubmit((values) => create.mutate(values))}
          >
            {create.isError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{errorMessage(create.error)}</AlertDescription>
              </Alert>
            ) : null}
            <FormField
              control={form.control}
              name="display_name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("name")}</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" placeholder={t("namePlaceholder")} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("email")}</FormLabel>
                  <FormControl>
                    <Input type="email" autoComplete="off" spellCheck={false} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("role")}</FormLabel>
                  <Select value={field.value} onValueChange={(value) => field.onChange(value as Role)}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="researcher">{tr("researcher")}</SelectItem>
                      <SelectItem value="admin">{tr("admin")}</SelectItem>
                    </SelectContent>
                  </Select>
                </FormItem>
              )}
            />
            {role === "admin" ? (
              <p className="text-sm text-muted-foreground">{t("adminSeesAll")}</p>
            ) : (
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">{t("clients")}</legend>
                {options.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noClients")}</p>
                ) : (
                  <div className="flex max-h-48 flex-col gap-2 overflow-y-auto rounded-md border p-3">
                    {options.map((client) => (
                      <CheckboxField
                        key={client.id}
                        label={client.name}
                        checked={selected.includes(client.id)}
                        onChange={(checked) =>
                          setSelected((prev) =>
                            checked ? [...prev, client.id] : prev.filter((id) => id !== client.id),
                          )
                        }
                      />
                    ))}
                  </div>
                )}
                <p className="text-xs text-muted-foreground">{t("clientsHint")}</p>
              </fieldset>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                {t("cancel")}
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? t("creating") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
