"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  addStage,
  addSubstage,
  issuesAt,
  MAX_STAGES,
  MAX_SUBSTAGES,
  MAX_TITLE_LENGTH,
  moveStage,
  moveSubstage,
  removeStage,
  removeSubstage,
  renameStage,
  renameSubstage,
  type Script,
  type ScriptIssue,
  validateScript,
} from "@/features/script/script-ops";

type Props = {
  value: Script;
  onChange: (next: Script) => void;
  readOnly?: boolean;
};

function useIssueMessage() {
  const t = useTranslations("script.issues");
  return (issue: ScriptIssue): string => {
    switch (issue.code) {
      case "title_empty":
        return t("title_empty");
      case "title_too_long":
        return t("title_too_long", { max: MAX_TITLE_LENGTH });
      case "too_many_stages":
        return t("too_many_stages", { max: MAX_STAGES });
      case "too_many_substages":
        return t("too_many_substages", { max: MAX_SUBSTAGES });
    }
  };
}

function ReadOnlyScript({ value }: { value: Script }) {
  const t = useTranslations("script");
  if (value.length === 0) return <p className="text-sm text-muted-foreground">{t("empty")}</p>;
  return (
    <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
      {value.map((stage, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: сценарий без стабильных id, порядок — его смысл
        <li key={i}>
          <span className="font-medium">{stage.title}</span>
          {(stage.children?.length ?? 0) > 0 && (
            <ol className="mt-1 flex list-decimal flex-col gap-1 pl-5 text-muted-foreground">
              {stage.children?.map((child, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: см. выше
                <li key={j}>{child.title}</li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ol>
  );
}

/** Редактор сценария в два уровня: этапы и подэтапы; добавить, удалить, переименовать, переставить кнопками. */
export function ScriptEditor({ value, onChange, readOnly = false }: Props) {
  const t = useTranslations("script");
  const issueMessage = useIssueMessage();

  if (readOnly) return <ReadOnlyScript value={value} />;

  const issues = validateScript(value);
  const generalIssues = issues.filter((issue) => issue.code === "too_many_stages");

  return (
    <div className="flex flex-col gap-3">
      {value.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
      <ol className="flex flex-col gap-3">
        {value.map((stage, i) => {
          const stageNumber = i + 1;
          const children = stage.children ?? [];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: сценарий без стабильных id, поля управляемые
            <li key={i} className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <div className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-sm text-muted-foreground" aria-hidden="true">
                  {stageNumber}.
                </span>
                <Input
                  value={stage.title}
                  onChange={(event) => onChange(renameStage(value, i, event.target.value))}
                  aria-label={t("stageLabel", { n: stageNumber })}
                  aria-invalid={issuesAt(issues, i).length > 0 || undefined}
                  placeholder={t("stagePlaceholder")}
                />
                <RowButtons
                  label={t("stageName", { n: stageNumber })}
                  canMoveUp={i > 0}
                  canMoveDown={i < value.length - 1}
                  onUp={() => onChange(moveStage(value, i, -1))}
                  onDown={() => onChange(moveStage(value, i, 1))}
                  onRemove={() => onChange(removeStage(value, i))}
                />
              </div>
              {issuesAt(issues, i).map((issue) => (
                <p key={issue.code} className="pl-8 text-sm text-destructive">
                  {issueMessage(issue)}
                </p>
              ))}
              <ol className="flex flex-col gap-2 pl-8">
                {children.map((child, j) => {
                  const substageNumber = `${stageNumber}.${j + 1}`;
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: см. выше
                    <li key={j} className="flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="w-8 shrink-0 text-sm text-muted-foreground" aria-hidden="true">
                          {substageNumber}
                        </span>
                        <Input
                          value={child.title}
                          onChange={(event) => onChange(renameSubstage(value, i, j, event.target.value))}
                          aria-label={t("substageLabel", { n: substageNumber })}
                          aria-invalid={issuesAt(issues, i, j).length > 0 || undefined}
                          placeholder={t("substagePlaceholder")}
                        />
                        <RowButtons
                          label={t("substageName", { n: substageNumber })}
                          canMoveUp={j > 0}
                          canMoveDown={j < children.length - 1}
                          onUp={() => onChange(moveSubstage(value, i, j, -1))}
                          onDown={() => onChange(moveSubstage(value, i, j, 1))}
                          onRemove={() => onChange(removeSubstage(value, i, j))}
                        />
                      </div>
                      {issuesAt(issues, i, j).map((issue) => (
                        <p key={issue.code} className="pl-10 text-sm text-destructive">
                          {issueMessage(issue)}
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ol>
              <div className="pl-8">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onChange(addSubstage(value, i))}
                  disabled={children.length >= MAX_SUBSTAGES}
                  aria-label={t("addSubstageTo", { n: stageNumber })}
                >
                  <Plus aria-hidden="true" />
                  {t("addSubstage")}
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      {generalIssues.map((issue) => (
        <p key={issue.code} className="text-sm text-destructive" role="alert">
          {issueMessage(issue)}
        </p>
      ))}
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange(addStage(value))}
          disabled={value.length >= MAX_STAGES}
        >
          <Plus aria-hidden="true" />
          {t("addStage")}
        </Button>
      </div>
    </div>
  );
}

function RowButtons({
  label,
  canMoveUp,
  canMoveDown,
  onUp,
  onDown,
  onRemove,
}: {
  label: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations("script");
  return (
    <div className="flex shrink-0 items-center">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onUp}
        disabled={!canMoveUp}
        aria-label={t("moveUp", { name: label })}
      >
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onDown}
        disabled={!canMoveDown}
        aria-label={t("moveDown", { name: label })}
      >
        <ArrowDown aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onRemove}
        aria-label={t("remove", { name: label })}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </div>
  );
}
