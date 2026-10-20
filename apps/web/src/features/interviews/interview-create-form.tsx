"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import type { DeviceProfileOut, ProjectOut } from "@/api/generated/types.gen";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ErrorAlert, ListSkeleton } from "@/components/query-states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
import { SourcesLine } from "@/features/interviews/sources-line";
import { groupByClient } from "@/features/projects/group-by-client";
import { useProjectOptions } from "@/features/projects/queries";
import { MAX_TITLE_LENGTH } from "@/features/script/script-ops";
import { cn } from "@/lib/utils";

/** Один профиль устройств как карточка с радиокнопкой; недоступный выключен и помечен «Скоро». */
function ProfileOption({ profile, selected }: { profile: DeviceProfileOut; selected: boolean }) {
  const t = useTranslations("interviews.create");
  const id = useId();
  return (
    <Label
      htmlFor={id}
      title={profile.available ? undefined : t("soonHint")}
      className={cn(
        "flex items-start gap-3 rounded-lg border bg-card p-3 text-sm leading-normal font-normal",
        profile.available ? "cursor-pointer hover:bg-accent/50" : "cursor-not-allowed opacity-60",
        selected && "border-primary bg-accent/40",
      )}
    >
      <RadioGroupItem id={id} value={profile.key} disabled={!profile.available} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-2 font-medium">
          {profile.title}
          {!profile.available && <Badge variant="outline">{t("soon")}</Badge>}
        </span>
        <span className="text-muted-foreground">
          <SourcesLine devices={profile.devices} />
        </span>
      </span>
    </Label>
  );
}

/** Правая колонка: что получится после нажатия «Создать интервью». */
function CreateSummary({
  project,
  profile,
}: {
  project: ProjectOut | undefined;
  profile: DeviceProfileOut | undefined;
}) {
  const t = useTranslations("interviews.create.summary");
  return (
    <Card className="lg:sticky lg:top-8">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col gap-4 text-sm">
          <div>
            <dt className="text-muted-foreground">{t("where")}</dt>
            <dd className="mt-0.5 font-medium">
              {project ? `${project.client_name} → ${project.name}` : t("noProject")}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("profile")}</dt>
            <dd className="mt-0.5 font-medium">{profile?.title ?? "—"}</dd>
          </div>
          <div>
            <dt className="mb-0.5 text-muted-foreground">{t("sources")}</dt>
            <dd>{profile ? <SourcesLine devices={profile.devices} /> : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("script")}</dt>
            <dd className="mt-0.5">
              {!project
                ? t("scriptNoProject")
                : project.script_template.length === 0
                  ? t("scriptEmpty")
                  : t("scriptFromTemplate", { count: project.script_template.length })}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

export function InterviewCreateForm({ defaultProjectId }: { defaultProjectId?: string }) {
  const t = useTranslations("interviews.create");
  const tv = useTranslations("validation");
  const router = useRouter();
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const projects = useProjectOptions();
  const profiles = useDeviceProfiles();
  const profileLabelId = useId();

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
      toast.success(t("created"));
      router.push(`/interviews/${interview.id}`);
    },
  });

  const selectedProjectId = form.watch("project_id");
  const selectedProfileKey = form.watch("device_profile_key");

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
  const selectedProject = projects.data.find((project) => project.id === selectedProjectId);
  const selectedProfile = profiles.data.find((profile) => profile.key === selectedProfileKey);

  return (
    <div>
      <PageHeader title={t("title")} breadcrumbs={[{ label: t("breadcrumb"), href: "/" }]} />
      {groups.length === 0 ? (
        <EmptyState text={t("noProjects")}>
          <Button asChild variant="outline" size="sm">
            <Link href="/clients">{t("toClients")}</Link>
          </Button>
        </EmptyState>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <Card>
            <CardHeader>
              <CardTitle role="heading" aria-level={2}>
                {t("formTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <Form {...form}>
                <form
                  onSubmit={form.handleSubmit((values) => create.mutate(values))}
                  className="flex flex-col gap-5"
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
                        <p id={profileLabelId} className="text-sm leading-none font-medium">
                          {t("profile")}
                        </p>
                        <p className="text-sm text-muted-foreground">{t("profileHint")}</p>
                        <RadioGroup
                          value={field.value}
                          onValueChange={field.onChange}
                          aria-labelledby={profileLabelId}
                          className="gap-2"
                        >
                          {profiles.data.map((profile) => (
                            <ProfileOption
                              key={profile.key}
                              profile={profile}
                              selected={field.value === profile.key}
                            />
                          ))}
                        </RadioGroup>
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
            </CardContent>
          </Card>
          <CreateSummary project={selectedProject} profile={selectedProfile} />
        </div>
      )}
    </div>
  );
}
