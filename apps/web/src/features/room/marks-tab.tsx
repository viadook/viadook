"use client";

import { Flag, MessageSquarePlus, Play, SkipForward, Square } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { MarkOut, StageOut } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  currentStep,
  formatElapsed,
  nextStep,
  openIntervalFor,
  runningTime,
  type StageStep,
} from "./timeline";

interface MarksTabProps {
  stages: StageOut[];
  marks: MarkOut[];
  startedAt: string | null;
  /** Серверное «сейчас», мс — для бегущего времени интервала. */
  nowMs: number;
  disabled: boolean;
  canMark: boolean;
  /** Только что поставленная клавишей M метка: к ней сразу просим комментарий. */
  justMarked: MarkOut | null;
  onStartInterval: (stageId: string) => void;
  onEndInterval: (markId: string) => void;
  onComment: (values: { label?: string; comment?: string }) => Promise<unknown>;
  onCommentToMark: (markId: string, comment: string) => Promise<unknown>;
  onDismissJustMarked: () => void;
}

/**
 * Вкладка «Сценарий»: что идёт сейчас и кнопка «Следующий этап», дерево этапов с таймерами,
 * внизу — комментарий к текущему этапу. Правила (подэтап идёт вместе с группой, новая группа закрывает
 * прежнюю) выполняет сервер; здесь только показ.
 */
export function MarksTab({
  stages,
  marks,
  startedAt,
  nowMs,
  disabled,
  canMark,
  justMarked,
  onStartInterval,
  onEndInterval,
  onComment,
  onCommentToMark,
  onDismissJustMarked,
}: MarksTabProps) {
  const t = useTranslations("room.timeline");
  const current = currentStep(stages, marks);
  const next = nextStep(stages, marks);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-3 border-b p-3">
        <CurrentStage
          current={current}
          marks={marks}
          next={next}
          nowMs={nowMs}
          disabled={disabled}
          hasStages={stages.length > 0}
          canMark={canMark}
          onNext={(step) => onStartInterval(step.id)}
        />
        {justMarked ? (
          <JustMarked
            key={justMarked.id}
            mark={justMarked}
            startedAt={startedAt}
            onComment={onCommentToMark}
            onDone={onDismissJustMarked}
          />
        ) : null}
      </div>

      <section className="min-h-0 flex-1 overflow-y-auto p-3" aria-label={t("stages")}>
        {stages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noStages")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {stages.map((stage) => {
              const groupOpen = openIntervalFor(marks, stage.id);
              return (
                <li key={stage.id} className="flex flex-col gap-1">
                  <StageRow
                    id={stage.id}
                    title={stage.title}
                    marks={marks}
                    nowMs={nowMs}
                    disabled={disabled}
                    strong
                    onStart={onStartInterval}
                    onEnd={onEndInterval}
                  />
                  {stage.children.length > 0 ? (
                    <ul
                      className={cn(
                        "ml-3 flex flex-col gap-1 border-l-2 pl-2",
                        groupOpen ? "border-status-live/50" : "border-border",
                      )}
                    >
                      {stage.children.map((child) => (
                        <li key={child.id}>
                          <StageRow
                            id={child.id}
                            title={child.title}
                            marks={marks}
                            nowMs={nowMs}
                            disabled={disabled}
                            onStart={onStartInterval}
                            onEnd={onEndInterval}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <CommentComposer current={current} disabled={disabled} canMark={canMark} onSubmit={onComment} />
    </div>
  );
}

function CurrentStage({
  current,
  marks,
  next,
  nowMs,
  disabled,
  hasStages,
  canMark,
  onNext,
}: {
  current: StageStep | null;
  marks: MarkOut[];
  next: StageStep | null;
  nowMs: number;
  disabled: boolean;
  hasStages: boolean;
  canMark: boolean;
  onNext: (step: StageStep) => void;
}) {
  const t = useTranslations("room.timeline.current");
  const open = current ? openIntervalFor(marks, current.id) : undefined;
  return (
    <div className="flex flex-col gap-2" data-testid="current-stage">
      <p className="text-xs font-medium text-muted-foreground uppercase">{t("title")}</p>
      {current ? (
        <p className="flex items-center gap-2">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-status-live" />
          <span className="min-w-0 flex-1 text-sm font-semibold break-words" data-testid="current-stage-path">
            {current.path}
          </span>
          {open ? <Timecode className="text-sm">{runningTime(open.started_at, nowMs)}</Timecode> : null}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {canMark ? (hasStages ? t("none") : t("noStages")) : t("notMarkable")}
        </p>
      )}
      {hasStages ? (
        <Button
          type="button"
          data-testid="next-stage"
          disabled={disabled || !next}
          onClick={() => next && onNext(next)}
        >
          <SkipForward aria-hidden="true" />
          {next ? (current ? t("next", { name: next.title }) : t("first", { name: next.title })) : t("done")}
        </Button>
      ) : null}
    </div>
  );
}

function StageRow({
  id,
  title,
  marks,
  nowMs,
  disabled,
  strong = false,
  onStart,
  onEnd,
}: {
  id: string;
  title: string;
  marks: MarkOut[];
  nowMs: number;
  disabled: boolean;
  strong?: boolean;
  onStart: (stageId: string) => void;
  onEnd: (markId: string) => void;
}) {
  const t = useTranslations("room.timeline");
  const open = openIntervalFor(marks, id);
  const toggleLabel = open ? t("endInterval") : t("startInterval");
  return (
    <div
      data-testid={`stage-${id}`}
      data-open={open ? "true" : "false"}
      className={cn(
        "flex min-h-9 items-center gap-1.5 rounded-md border border-transparent py-0.5 pr-1 pl-2",
        open && "border-status-live/40 bg-status-live-soft",
      )}
    >
      <span className={cn("min-w-0 flex-1 text-sm break-words", strong && "font-medium")}>{title}</span>
      {open ? (
        <span className="inline-flex items-center gap-1.5 text-xs" data-testid="interval-running">
          <span className="sr-only">{t("intervalOpen")}</span>
          <Timecode>{runningTime(open.started_at, nowMs)}</Timecode>
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant={open ? "default" : "ghost"}
            aria-label={toggleLabel}
            disabled={disabled}
            onClick={() => (open ? onEnd(open.id) : onStart(id))}
          >
            {open ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{toggleLabel}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Комментарий к текущему этапу; если этап не запущен, нужно короткое название метки. */
function CommentComposer({
  current,
  disabled,
  canMark,
  onSubmit,
}: {
  current: StageStep | null;
  disabled: boolean;
  canMark: boolean;
  onSubmit: (values: { label?: string; comment?: string }) => Promise<unknown>;
}) {
  const t = useTranslations("room.timeline.composer");
  const [label, setLabel] = useState("");
  const [comment, setComment] = useState("");
  const [error, setError] = useState(false);
  const needsLabel = current === null;

  async function submit() {
    const text = comment.trim();
    const name = label.trim();
    if (needsLabel ? !name : !text) {
      setError(true);
      return;
    }
    setError(false);
    try {
      await onSubmit({ label: needsLabel ? name : undefined, comment: text || undefined });
      setLabel("");
      setComment("");
    } catch {
      // ошибку показала мутация; текст остаётся, чтобы повторить
    }
  }

  return (
    <form
      noValidate
      aria-label={t("title")}
      className="flex flex-col gap-2 border-t bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <MessageSquarePlus aria-hidden="true" className="size-4 text-primary" />
        {current ? t("toStage", { path: current.path }) : t("noStage")}
      </p>
      {needsLabel ? (
        <Input
          aria-label={t("label")}
          placeholder={t("labelPlaceholder")}
          autoComplete="off"
          disabled={disabled}
          aria-invalid={error && !label.trim()}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      ) : null}
      <Textarea
        rows={2}
        aria-label={t("comment")}
        placeholder={t("placeholder")}
        autoComplete="off"
        disabled={disabled}
        aria-invalid={error && !needsLabel && !comment.trim()}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {needsLabel ? t("labelRequired") : t("commentRequired")}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {canMark ? (
            <>
              <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border bg-muted px-1.5 font-mono text-xs text-foreground">
                M
              </kbd>
              {t("hotkeyHint")}
            </>
          ) : null}
        </p>
        <Button type="submit" size="sm" disabled={disabled}>
          {t("submit")}
        </Button>
      </div>
    </form>
  );
}

/** Метка, поставленная клавишей M: поле комментария сразу в фокусе, Enter сохраняет, Esc пропускает. */
function JustMarked({
  mark,
  startedAt,
  onComment,
  onDone,
}: {
  mark: MarkOut;
  startedAt: string | null;
  onComment: (markId: string, comment: string) => Promise<unknown>;
  onDone: () => void;
}) {
  const t = useTranslations("room.timeline.just");
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  async function save() {
    const comment = draft.trim();
    if (!comment) {
      onDone();
      return;
    }
    setSaving(true);
    try {
      await onComment(mark.id, comment);
      onDone();
    } catch {
      // ошибку показала мутация; поле остаётся, чтобы повторить
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      data-testid="just-marked"
      aria-label={t("title")}
      className="flex flex-col gap-2 rounded-lg border border-primary bg-accent p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <Flag aria-hidden="true" className="size-4 text-primary" />
        {t("title")}
        <Timecode className="text-muted-foreground">
          {formatElapsed(mark.started_at, startedAt) ?? t("beforeStart")}
        </Timecode>
      </p>
      <Input
        ref={inputRef}
        value={draft}
        aria-label={t("comment")}
        placeholder={t("placeholder")}
        autoComplete="off"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
        }}
        disabled={saving}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {t("save")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t("skip")}
        </Button>
      </div>
    </form>
  );
}
