"use client";

import { useMutation } from "@tanstack/react-query";
import { Flag, Pencil, Timer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { roomPatchMark } from "@/api/generated/sdk.gen";
import type { EventOut, MarkOut, StageOut } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { lossReasonKey } from "@/features/livekit/reasons";
import { buildFeed, type FeedItem, formatElapsed, lowerFirst, stageTitles, uniqueTexts } from "./timeline";

interface FeedTabProps {
  stages: StageOut[];
  marks: MarkOut[];
  events: EventOut[];
  startedAt: string | null;
  onChanged: () => void;
  onError: (error: unknown) => void;
}

/** Вкладка «Лента»: метки и события по времени сервера, новые сверху; комментарий метки правится по месту. */
export function FeedTab({ stages, marks, events, startedAt, onChanged, onError }: FeedTabProps) {
  const t = useTranslations("room.timeline.feed");
  const titles = useMemo(() => stageTitles(stages), [stages]);
  const feed = useMemo(() => buildFeed(marks, events), [marks, events]);

  if (feed.length === 0) return <p className="text-sm text-muted-foreground">{t("empty")}</p>;
  return (
    <ol className="flex flex-col gap-1" data-testid="feed">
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
  const timeCell = (
    <Timecode className="w-16 shrink-0 pt-0.5 text-xs whitespace-nowrap text-muted-foreground">
      {time}
    </Timecode>
  );

  if (item.kind === "mark") {
    const { mark } = item;
    const stage = mark.stage_id ? titles.get(mark.stage_id) : undefined;
    const title = mark.label ?? stage ?? t("untitled");
    const end = mark.ended_at ? formatElapsed(mark.ended_at, startedAt) : null;
    const Icon = mark.kind === "interval" ? Timer : Flag;
    return (
      <li className="flex gap-2 rounded-md px-2 py-1.5 text-sm" data-testid="feed-mark">
        {timeCell}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-start gap-1.5 font-medium">
            <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
            <span className="sr-only">{mark.kind === "interval" ? t("markInterval") : t("markPoint")}: </span>
            <span className="min-w-0 break-words">{title}</span>
          </span>
          {mark.kind === "interval" ? (
            <Timecode className="text-xs text-muted-foreground">
              {time} – {end ?? "…"}
            </Timecode>
          ) : null}
          <MarkComment mark={mark} onChanged={onChanged} onError={onError} />
        </div>
      </li>
    );
  }

  if (item.kind === "pause") {
    const end = item.end ? formatElapsed(item.end, startedAt) : null;
    const reasons = uniqueTexts(
      item.lost.map((lost) => lowerFirst(tr(lossReasonKey(lost.reason), { source: lost.source }))),
    );
    return (
      <li
        className="flex gap-2 rounded-md border border-status-paused/50 bg-status-paused-soft px-2 py-1.5 text-sm"
        data-testid="feed-pause"
      >
        {timeCell}
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{end ? t("pauseRange", { end }) : t("pauseOngoing")}</span>
          {reasons.length > 0 ? (
            <span className="text-xs text-muted-foreground">{reasons.join("; ")}</span>
          ) : null}
        </div>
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
    <li className="flex gap-2 px-2 py-1.5 text-sm text-muted-foreground" data-testid="feed-event">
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
          autoFocus
          autoComplete="off"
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
    <div className="flex flex-wrap items-start gap-1">
      {mark.comment ? (
        <span className="min-w-0 flex-1 break-words text-muted-foreground">{mark.comment}</span>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={mark.comment ? t("editComment") : t("addComment")}
            onClick={() => {
              setDraft(mark.comment ?? "");
              setEditing(true);
            }}
          >
            <Pencil aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{mark.comment ? t("editComment") : t("addComment")}</TooltipContent>
      </Tooltip>
    </div>
  );
}
