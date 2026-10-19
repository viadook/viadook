"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import type { InterviewDetail } from "@/api/generated/types.gen";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { interviewsApi, interviewsKey } from "@/features/interviews/queries";
import { ScriptEditor } from "@/features/script/script-editor";
import {
  MAX_TITLE_LENGTH,
  normalizeScript,
  scriptFromStages,
  scriptsEqual,
  validateScript,
} from "@/features/script/script-ops";

/** Название и сценарий интервью: правка только в `planned`, иначе чтение с пояснением. */
export function InterviewScriptSection({ interview }: { interview: InterviewDetail }) {
  const t = useTranslations("interviews.script");
  const tv = useTranslations("validation");
  const queryClient = useQueryClient();
  const errorMessage = useApiErrorMessage();
  const titleId = useId();

  const saved = {
    title: interview.title,
    script: scriptFromStages(interview.stages),
  };
  const [title, setTitle] = useState(saved.title);
  const [script, setScript] = useState(saved.script);

  const editable = interview.status === "planned" && interview.archived_at === null;
  const trimmedTitle = title.trim();
  const titleError =
    trimmedTitle.length === 0
      ? tv("required")
      : trimmedTitle.length > MAX_TITLE_LENGTH
        ? tv("maxLength", { max: MAX_TITLE_LENGTH })
        : null;
  const valid = titleError === null && validateScript(script).length === 0;
  const dirty = trimmedTitle !== saved.title || !scriptsEqual(script, saved.script);

  const save = useMutation({
    mutationFn: () =>
      interviewsApi.update(interview.id, { title: trimmedTitle, stages: normalizeScript(script) }),
    onSuccess: async (updated) => {
      queryClient.setQueryData([...interviewsKey, "detail", interview.id], updated);
      setTitle(updated.title);
      setScript(scriptFromStages(updated.stages));
      toast.success(t("saved"));
      await queryClient.invalidateQueries({ queryKey: interviewsKey });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
        <CardDescription>{editable ? t("descriptionEditable") : t("readOnlyHint")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {save.isError && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(save.error)}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={titleId}>{t("name")}</Label>
          <Input
            id={titleId}
            value={editable ? title : saved.title}
            onChange={(event) => setTitle(event.target.value)}
            readOnly={!editable}
            aria-invalid={editable && titleError !== null ? true : undefined}
          />
          {editable && titleError && <p className="text-sm text-destructive">{titleError}</p>}
        </div>
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t("stages")}</h3>
          <ScriptEditor value={editable ? script : saved.script} onChange={setScript} readOnly={!editable} />
        </div>
        {editable && (
          <div>
            <Button onClick={() => save.mutate()} disabled={!dirty || !valid || save.isPending}>
              {save.isPending ? t("saving") : t("save")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
