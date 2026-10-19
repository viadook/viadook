"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { roomCreateMark, roomEndMark, roomPatchMark } from "@/api/generated/sdk.gen";
import type { EventOut, MarkOut, StageOut } from "@/api/generated/types.gen";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { lossReasonKey } from "@/features/livekit/reasons";
import { buildFeed, type FeedItem, formatElapsed, openIntervalFor, stageTitles } from "./timeline";
import { useRoomErrorMessage } from "./use-room-error";

interface TimelinePanelProps {
  interviewId: string;
  stages: StageOut[];
  marks: MarkOut[];
  events: EventOut[];
  startedAt: string | null;
  canMark: boolean;
  onChanged: () => void;
}

/** Левая панель: дерево этапов с кнопками меток, свободная метка и лента меток/событий. */
export function TimelinePanel({
  interviewId,
  stages,
  marks,
  events,
  startedAt,
  canMark,
  onChanged,
}: TimelinePanelProps) {
  const t = useTranslations("room.timeline");
  const errorMessage = useRoomErrorMessage();

  const onError = (error: unknown) => toast.error(errorMessage(error));
  const createMark = useMutation({
    mutationFn: async (body: {
      kind: "point" | "interval";
      stage_id?: string;
      label?: string;
      comment?: string;
    }) => (await roomCreateMark({ path: { interview_id: interviewId }, body, throwOnError: true })).data,
    onSuccess: onChanged,
    onError,
  });
  const endMark = useMutation({
    mutationFn: async (markId: string) =>
      (await roomEndMark({ path: { mark_id: markId }, throwOnError: true })).data,
    onSuccess: onChanged,
    onError,
  });

  const titles = useMemo(() => stageTitles(stages), [stages]);
  const feed = useMemo(() => buildFeed(marks, events), [marks, events]);
  const busy = createMark.isPending || endMark.isPending;

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-label={t("stages")}>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        {canMark ? null : <p className="text-sm text-muted-foreground">{t("notMarkable")}</p>}
        {stages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noStages")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {stages.map((stage) => (
              <li key={stage.id} className="flex flex-col gap-2">
                <StageRow
                  id={stage.id}
                  title={stage.title}
                  marks={marks}
                  disabled={!canMark || busy}
                  onStart={(id) => createMark.mutate({ kind: "interval", stage_id: id })}
                  onEnd={(markId) => endMark.mutate(markId)}
                  onPoint={(id) => createMark.mutate({ kind: "point", stage_id: id })}
                  strong
                />
                {stage.children.length > 0 ? (
                  <ul className="ml-4 flex flex-col gap-2 border-l border-border pl-3">
                    {stage.children.map((child) => (
                      <li key={child.id}>
                        <StageRow
                          id={child.id}
                          title={child.title}
                          marks={marks}
                          disabled={!canMark || busy}
                          onStart={(id) => createMark.mutate({ kind: "interval", stage_id: id })}
                          onEnd={(markId) => endMark.mutate(markId)}
                          onPoint={(id) => createMark.mutate({ kind: "point", stage_id: id })}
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

      <FreeMarkForm
        disabled={!canMark || busy}
        onSubmit={(values) => createMark.mutateAsync({ kind: "point", ...values })}
      />

      <section className="flex flex-col gap-2" aria-label={t("feed.title")}>
        <h2 className="text-base font-semibold">{t("feed.title")}</h2>
        {feed.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("feed.empty")}</p>
        ) : (
          <ol className="flex flex-col gap-2" data-testid="feed">
            {feed.map((item) => (
              <FeedRow
                key={item.key}
                item={item}
                startedAt={startedAt}
                titles={titles}
                onChanged={onChanged}
                onError={onError}
              />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function StageRow({
  id,
  title,
  marks,
  disabled,
  strong = false,
  onStart,
  onEnd,
  onPoint,
}: {
  id: string;
  title: string;
  marks: MarkOut[];
  disabled: boolean;
  strong?: boolean;
  onStart: (id: string) => void;
  onEnd: (markId: string) => void;
  onPoint: (id: string) => void;
}) {
  const t = useTranslations("room.timeline");
  const open = openIntervalFor(marks, id);
  return (
    <div className="flex flex-col gap-1.5" data-testid={`stage-${id}`}>
      <div className="flex items-center justify-between gap-2">
        <span className={strong ? "text-sm font-medium" : "text-sm"}>{title}</span>
        {open ? <span className="text-xs text-status-live">{t("intervalOpen")}</span> : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="outline" disabled={disabled || Boolean(open)} onClick={() => onStart(id)}>
          {t("startInterval")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || !open}
          onClick={() => open && onEnd(open.id)}
        >
          {t("endInterval")}
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onPoint(id)}>
          {t("point")}
        </Button>
      </div>
    </div>
  );
}

function FreeMarkForm({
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
        className="flex flex-col gap-2 rounded-lg border border-border p-3"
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
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <FormField
          control={form.control}
          name="label"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("label")}</FormLabel>
              <FormControl>
                <Input disabled={disabled} {...field} />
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
                <Textarea rows={2} disabled={disabled} {...field} />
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

function FeedRow({
  item,
  startedAt,
  titles,
  onChanged,
  onError,
}: {
  item: FeedItem;
  startedAt: string | null;
  titles: Map<string, string>;
  onChanged: () => void;
  onError: (error: unknown) => void;
}) {
  const t = useTranslations("room.timeline.feed");
  const te = useTranslations("room.events");
  const tr = useTranslations("room.reason");
  const ts = useTranslations("room.sourceNameLower");

  const time = formatElapsed(item.at, startedAt) ?? t("beforeStart");
  const timeCell = <span className="w-14 shrink-0 text-xs text-muted-foreground tabular-nums">{time}</span>;

  if (item.kind === "mark") {
    const { mark } = item;
    const stage = mark.stage_id ? titles.get(mark.stage_id) : undefined;
    const title = mark.label ?? stage ?? t("untitled");
    const end = mark.ended_at ? formatElapsed(mark.ended_at, startedAt) : null;
    return (
      <li className="flex gap-2 text-sm" data-testid="feed-mark">
        {timeCell}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-medium">
            {mark.kind === "interval" ? t("markInterval") : t("markPoint")}: {title}
            {mark.kind === "interval" ? ` (${time}${end ? ` – ${end}` : " …"})` : ""}
          </span>
          <MarkComment mark={mark} onChanged={onChanged} onError={onError} />
        </div>
      </li>
    );
  }

  if (item.kind === "pause") {
    const end = item.end ? formatElapsed(item.end, startedAt) : null;
    return (
      <li className="flex gap-2 text-sm text-status-paused" data-testid="feed-pause">
        {timeCell}
        <span className="font-medium">{end ? t("pauseRange", { end }) : t("pauseOngoing")}</span>
      </li>
    );
  }

  const { event } = item;
  const payload = event.payload as { source?: string; reason?: string };
  const source =
    payload.source === "camera" || payload.source === "microphone" || payload.source === "screen"
      ? payload.source
      : null;
  let text: string;
  if (event.type === "source_lost") {
    text = te("source_lost", {
      reason: tr(lossReasonKey(payload.reason), { source: source ?? "other" }),
      source: source ? ts(source) : "",
    });
  } else if (event.type === "source_live") {
    text = te("source_live", { source: source ? ts(source) : "" });
  } else {
    text = te.has(event.type) ? te(event.type) : event.type;
  }
  return (
    <li className="flex gap-2 text-sm text-muted-foreground" data-testid="feed-event">
      {timeCell}
      <span>{text}</span>
    </li>
  );
}

function MarkComment({
  mark,
  onChanged,
  onError,
}: {
  mark: MarkOut;
  onChanged: () => void;
  onError: (error: unknown) => void;
}) {
  const t = useTranslations("room.timeline.feed");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(mark.comment ?? "");
  const save = useMutation({
    mutationFn: async (comment: string) =>
      (
        await roomPatchMark({
          path: { mark_id: mark.id },
          body: { comment: comment.trim() || null },
          throwOnError: true,
        })
      ).data,
    onSuccess: () => {
      setEditing(false);
      onChanged();
    },
    onError,
  });

  if (editing) {
    return (
      <div className="flex flex-col gap-2">
        <Textarea
          rows={2}
          aria-label={t("editComment")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <div className="flex gap-2">
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate(draft)}>
            {t("saveComment")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDraft(mark.comment ?? "");
              setEditing(false);
            }}
          >
            {t("cancelComment")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {mark.comment ? <span className="text-muted-foreground">{mark.comment}</span> : null}
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2"
        onClick={() => {
          setDraft(mark.comment ?? "");
          setEditing(true);
        }}
      >
        {mark.comment ? t("editComment") : t("addComment")}
      </Button>
    </div>
  );
}
