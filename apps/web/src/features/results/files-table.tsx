"use client";

import { Download, Eye, Headphones } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ResultFileOut, SegmentStatus } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { resultUrls } from "./queries";
import { formatBytes, formatClock, isPlayable, offsetMs } from "./timeline";
import { useTrackName } from "./use-track-name";

type Props = {
  interviewId: string;
  files: ResultFileOut[];
  startedAt: string | null;
  onWatch: (file: ResultFileOut) => void;
};

/** Плашка статуса файла: мягкий фон и точка по токенам статусов. */
const STATUS_STYLE: Record<SegmentStatus, { pill: string; dot: string }> = {
  completed: { pill: "bg-status-live-soft", dot: "bg-status-live" },
  recording: { pill: "bg-status-paused-soft", dot: "bg-status-paused" },
  failed: { pill: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
};

/** Файлы записи компактным списком: подходит для боковой панели; у каждого — «Смотреть/Слушать» и «Скачать». */
export function FilesList({ interviewId, files, startedAt, onWatch }: Props) {
  const t = useTranslations("results.files");
  const trackName = useTrackName();

  return (
    <ul className="flex flex-col gap-2 p-3" aria-label={t("title")}>
      {files.map((file) => {
        const name = `${trackName(file)} #${file.segment_no}`;
        const canWatch = isPlayable(file);
        const isAudio = file.kind === "audio";
        const style = STATUS_STYLE[file.status];
        return (
          <li
            key={file.id}
            data-testid="file-row"
            data-available={file.available}
            className={cn(
              "flex flex-col gap-2 rounded-md border bg-card p-2.5",
              !file.available && "text-muted-foreground",
            )}
          >
            <div className="flex items-center gap-2">
              <SourceIcon source={file.source} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={name}>
                {name}
              </span>
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
                  style.pill,
                )}
              >
                <span aria-hidden="true" className={cn("size-2 rounded-full", style.dot)} />
                {t(`status_${file.status}`)}
              </span>
            </div>
            <dl className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
              <div className="flex gap-1">
                <dt>{t("start")}</dt>
                <dd>
                  <Timecode>
                    {file.started_at && startedAt ? formatClock(offsetMs(file.started_at, startedAt)) : "—"}
                  </Timecode>
                </dd>
              </div>
              <div className="flex gap-1">
                <dt>{t("duration")}</dt>
                <dd>
                  <Timecode>{file.duration_ms !== null ? formatClock(file.duration_ms) : "—"}</Timecode>
                </dd>
              </div>
              <div className="flex gap-1">
                <dt>{t("origin")}</dt>
                <dd>{t(file.origin === "client_local" ? "origin_client_local" : "origin_server_egress")}</dd>
              </div>
              <div className="flex gap-1">
                <dt>{t("size")}</dt>
                <dd>
                  <Timecode>{file.size_bytes !== null ? formatBytes(file.size_bytes) : "—"}</Timecode>
                </dd>
              </div>
            </dl>
            {file.available && file.origin === "client_local" ? (
              <p className="text-xs text-muted-foreground" data-testid="file-sync">
                {file.sync_method === "audio_xcorr"
                  ? t("syncAudio", { ms: Math.max(1, Math.round(file.sync_error_ms ?? 0)) })
                  : t("syncClock")}
              </p>
            ) : null}
            {file.available && !file.primary ? (
              <p className="text-xs text-muted-foreground">{t("spare")}</p>
            ) : null}
            {file.available ? null : (
              <p className="text-xs">
                {file.status === "failed" ? t("unavailableFailed") : t("unavailable")}
              </p>
            )}
            <div className="flex gap-1.5">
              {canWatch && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={isAudio ? t("listenLabel", { name }) : t("watchLabel", { name })}
                  onClick={() => onWatch(file)}
                >
                  {isAudio ? <Headphones aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  {isAudio ? t("listen") : t("watch")}
                </Button>
              )}
              {file.available && (
                <Button asChild variant="outline" size="sm">
                  <a
                    href={resultUrls.file(interviewId, file.id, true)}
                    download={file.file_name}
                    aria-label={t("downloadLabel", { name })}
                  >
                    <Download aria-hidden="true" />
                    {t("download")}
                  </a>
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
