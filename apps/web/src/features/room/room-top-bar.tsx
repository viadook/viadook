"use client";

import type { Room } from "livekit-client";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { InterviewStatus, SourceOut } from "@/api/generated/types.gen";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { StatusBadge } from "@/features/interviews/status-badge";
import { MediaToggles } from "./media-toggles";
import { SourceChips } from "./source-chips";
import { formatClockMs, type RoomActions } from "./timeline";

interface RoomTopBarProps {
  interviewId: string;
  /** Комната LiveKit интервьюера (нет, пока не подключился) — для кнопок камеры и микрофона. */
  room: Room | null;
  title: string;
  status: InterviewStatus;
  startedAt: string | null;
  /** Серверное «сейчас», мс. */
  nowMs: number;
  sources: SourceOut[];
  actions: RoomActions;
  canStart: boolean;
  /** Что мешает начать — для подсказки у выключенной кнопки. */
  startHint: string;
  starting: boolean;
  finishing: boolean;
  onStart: () => void;
  onFinish: () => void;
}

/** Верхняя панель комнаты: назад и название, время от начала, источники респондента, запись и главные кнопки. */
export function RoomTopBar({
  interviewId,
  room,
  title,
  status,
  startedAt,
  nowMs,
  sources,
  actions,
  canStart,
  startHint,
  starting,
  finishing,
  onStart,
  onFinish,
}: RoomTopBarProps) {
  const t = useTranslations("room");
  const elapsed = startedAt ? formatClockMs(nowMs - Date.parse(startedAt)) : "00:00";

  return (
    <header className="grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-4 border-b bg-card px-4">
      <div className="flex min-w-0 items-center gap-3">
        <Button asChild variant="ghost" size="icon" className="shrink-0">
          <Link href={`/interviews/${interviewId}`} aria-label={t("backLabel")}>
            <ArrowLeft aria-hidden="true" />
          </Link>
        </Button>
        <h1 className="min-w-0 truncate text-base font-semibold" title={title}>
          {title}
        </h1>
        <StatusBadge status={status} className="shrink-0" />
        <Timecode className={startedAt ? "shrink-0 text-sm" : "shrink-0 text-sm text-muted-foreground"}>
          <span role="timer" aria-label={t("timer")} data-testid="room-timer">
            {elapsed}
          </span>
        </Timecode>
      </div>

      <SourceChips sources={sources} />

      <div className="flex items-center justify-end gap-3">
        <MediaToggles room={room} />
        {actions.recording ? (
          <span
            className="inline-flex items-center gap-2 text-sm font-medium"
            data-testid="recording-indicator"
          >
            <span aria-hidden="true" className="size-2.5 rounded-full bg-record" />
            <span className="hidden xl:inline">{t("recording")}</span>
            <span className="sr-only xl:hidden">{t("recording")}</span>
          </span>
        ) : null}

        {actions.canStart ? (
          canStart ? (
            <Button onClick={onStart} disabled={starting}>
              {starting ? t("actions.starting") : t("actions.start")}
            </Button>
          ) : (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* aria-disabled вместо disabled: выключенная кнопка не получает наведения и фокуса, а подсказка нужна */}
                  <Button
                    aria-disabled="true"
                    aria-describedby="start-hint"
                    className="cursor-not-allowed opacity-50"
                  >
                    {t("actions.start")}
                  </Button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64">{startHint}</TooltipContent>
              </Tooltip>
              <span id="start-hint" className="sr-only">
                {startHint}
              </span>
            </>
          )
        ) : null}

        {actions.canFinish ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant="outline"
                disabled={finishing}
                className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                {finishing ? t("actions.finishing") : t("actions.finish")}
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t("finishDialog.title")}</DialogTitle>
                <DialogDescription>{t("finishDialog.description")}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">{t("finishDialog.cancel")}</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button variant="destructive" onClick={onFinish}>
                    {t("finishDialog.confirm")}
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null}
      </div>
    </header>
  );
}
