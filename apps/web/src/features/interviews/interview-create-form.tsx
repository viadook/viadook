"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { ProjectOut } from "@/api/generated/types.gen";
import { EmptyState, PageHeader } from "@/components/empty-state";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { interviewsApi, interviewsKey, useDeviceProfiles } from "@/features/interviews/queries";
import { useProjectOptions } from "@/features/projects/queries";
import { MAX_TITLE_LENGTH } from "@/features/script/script-ops";

function groupByClient(projects: ProjectOut[]) {
  const groups = new Map<string, { name: string; projects: ProjectOut[] }>();
  for (const project of projects) {
    const group = groups.get(project.client_id) ?? { name: project.client_name, projects: [] };
    group.projects.push(project);
    groups.set(project.client_id, group);
  }
  return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
}

export function InterviewCreateForm({ defaultProjectId }: { defaultProjectId?: string }) {
  const t = useTranslations("interviews.create");
  const tv = useTranslations("validation");
  const router = useRouter();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const projects = useProjectOptions();
  const profiles = useDeviceProfiles();

  const schema = useMemo(
    () =>
      z.object({
        project_id: z.string().min(1, tv("required")),
        title: z
          .string()
          .trim()
          .min(1, tv("required"))
          .max(MAX_TITLE_LENGTH, tv("maxLength", { max: MAX_TITLE_LENGTH })),
        device_profile_key: z.string().min(1, tv("required")),
      }),
    [tv],
  );
  type Values = z.infer<typeof schema>;

  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { project_id: defaultProjectId ?? "", title: "", device_profile_key: "" },
  });

  // Профиль по умолчанию — первый доступный.
  const firstAvailable = profiles.data?.find((profile) => profile.available)?.key;
  useEffect(() => {
    if (firstAvailable && !form.getValues("device_profile_key")) {
      form.setValue("device_profile_key", firstAvailable);
    }
  }, [firstAvailable, form]);

  const create = useMutation({
    mutationFn: (values: Values) => interviewsApi.create(values),
    onSuccess: async (interview) => {
      await queryClient.invalidateQueries({ queryKey: interviewsKey });
      router.push(`/interviews/${interview.id}`);
    },
  });

  if (projects.isPending || profiles.isPending) return <ListSkeleton rows={3} />;
  if (projects.isError || profiles.isError) {
    return (
      <ErrorAlert
        error={projects.error ?? profiles.error}
        onRetry={() => {
          void projects.refetch();
          void profiles.refetch();
        }}
      />
    );
  }

  const groups = groupByClient(projects.data);

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4">
      <PageHeader title={t("title")} />
      {groups.length === 0 ? (
        <EmptyState text={t("noProjects")}>
          <Button asChild variant="outline" size="sm" className="mt-3">
            <Link href="/clients">{t("toClients")}</Link>
          </Button>
        </EmptyState>
      ) : (
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => create.mutate(values))}
            className="flex flex-col gap-4"
            noValidate
          >
            {create.isError && (
              <Alert variant="destructive">
                <AlertDescription>{errorMessage(create.error)}</AlertDescription>
              </Alert>
            )}
            <FormField
              control={form.control}
              name="project_id"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("project")}</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder={t("projectPlaceholder")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {groups.map((group) => (
                        <SelectGroup key={group.id}>
                          <SelectLabel>{group.name}</SelectLabel>
                          {group.projects.map((project) => (
                            <SelectItem key={project.id} value={project.id}>
                              {project.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="title"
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
              name="device_profile_key"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("profile")}</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder={t("profilePlaceholder")} />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {profiles.data.map((profile) => (
                        <SelectItem key={profile.key} value={profile.key} disabled={!profile.available}>
                          {profile.available ? profile.title : t("profileSoon", { title: profile.title })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex gap-2">
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? t("submitting") : t("submit")}
              </Button>
              <Button asChild variant="outline">
                <Link href="/">{t("cancel")}</Link>
              </Button>
            </div>
          </form>
        </Form>
      )}
    </div>
  );
}
