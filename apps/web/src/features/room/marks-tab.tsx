"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Flag, Play, Square } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { MarkOut, StageOut } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatElapsed, openIntervalFor, runningTime } from "./timeline";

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
  onPoint: (stageId: string) => void;
  onFreeMark: (values: { label: string; comment?: string }) => Promise<unknown>;
  onComment: (markId: string, comment: string) => Promise<unknown>;
  onDismissJustMarked: () => void;
}

/** Вкладка «Метки»: подсказка про M, комментарий к новой метке, дерево этапов, быстрая метка. */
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
  onPoint,
  onFreeMark,
  onComment,
  onDismissJustMarked,
}: MarksTabProps) {
  const t = useTranslations("room.timeline");

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        {canMark ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border bg-muted px-1.5 font-mono text-xs text-foreground">
              M
            </kbd>
            {t("hotkeyHint")}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{t("notMarkable")}</p>
        )}
        {justMarked ? (
          <JustMarked
            key={justMarked.id}
            mark={justMarked}
            startedAt={startedAt}
            onComment={onComment}
            onDone={onDismissJustMarked}
          />
        ) : null}
      </div>

      <section className="flex flex-col gap-2" aria-label={t("stages")}>
        <h2 className="text-sm font-semibold">{t("stages")}</h2>
        {stages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noStages")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {stages.map((stage) => (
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
                  onPoint={onPoint}
                />
                {stage.children.length > 0 ? (
                  <ul className="ml-3 flex flex-col gap-1 border-l pl-2">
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
                          onPoint={onPoint}
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <QuickMarkForm disabled={disabled} onSubmit={onFreeMark} />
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
  onPoint,
}: {
  id: string;
  title: string;
  marks: MarkOut[];
  nowMs: number;
  disabled: boolean;
  strong?: boolean;
  onStart: (stageId: string) => void;
  onEnd: (markId: string) => void;
  onPoint: (stageId: string) => void;
}) {
  const t = useTranslations("room.timeline");
  const open = openIntervalFor(marks, id);
  const toggleLabel = open ? t("endInterval") : t("startInterval");
  return (
    <div
      data-testid={`stage-${id}`}
      data-open={open ? "true" : "false"}
      className={cn(
        "flex min-h-9 items-center gap-1 rounded-md border border-transparent py-0.5 pr-1 pl-2",
        open && "border-status-live/40 bg-status-live-soft",
      )}
    >
      <span className={cn("min-w-0 flex-1 truncate text-sm", strong && "font-medium")} title={title}>
        {title}
      </span>
      {open ? (
        <span className="inline-flex items-center gap-1.5 text-xs" data-testid="interval-running">
          <span aria-hidden="true" className="size-2 rounded-full bg-status-live" />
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
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={t("point")}
            disabled={disabled}
            onClick={() => onPoint(id)}
          >
            <Flag aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t("point")}</TooltipContent>
      </Tooltip>
    </div>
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

function QuickMarkForm({
  disabled,
  onSubmit,
}: {
  disabled: boolean;
  onSubmit: (values: { label: string; comment?: string }) => Promise<unknown>;
}) {
  const t = useTranslations("room.timeline.free");
  const tv = useTranslations("validation");
  const schema = useMemo(
    () => z.object({ label: z.string().trim().min(1, tv("required")), comment: z.string() }),
    [tv],
  );
  type Values = z.infer<typeof schema>;
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { label: "", comment: "" } });

  return (
    <Form {...form}>
      <form
        noValidate
        className="flex flex-col gap-3 rounded-lg border bg-card p-3"
        aria-label={t("title")}
        onSubmit={form.handleSubmit(async (values) => {
          try {
            await onSubmit({ label: values.label.trim(), comment: values.comment.trim() || undefined });
            form.reset();
          } catch {
            // ошибку уже показала мутация
          }
        })}
      >
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        <FormField
          control={form.control}
          name="label"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("label")}</FormLabel>
              <FormControl>
                <Input disabled={disabled} autoComplete="off" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="comment"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("comment")}</FormLabel>
              <FormControl>
                <Textarea rows={2} disabled={disabled} autoComplete="off" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button type="submit" size="sm" className="w-fit" disabled={disabled}>
          {t("submit")}
        </Button>
      </form>
    </Form>
  );
}
