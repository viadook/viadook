"use client";

import { Download, Eye, Headphones } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ResultFileOut, SegmentStatus } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Timecode } from "@/components/timecode";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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

export function FilesTable({ interviewId, files, startedAt, onWatch }: Props) {
  const t = useTranslations("results.files");
  const tr = useTranslations("results");
  const trackName = useTrackName();

  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {t("title")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("source")}</TableHead>
              <TableHead>{t("role")}</TableHead>
              <TableHead>{t("segment")}</TableHead>
              <TableHead>{t("start")}</TableHead>
              <TableHead>{t("duration")}</TableHead>
              <TableHead>{t("size")}</TableHead>
              <TableHead>{t("status")}</TableHead>
              <TableHead className="text-right">{t("actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.map((file) => {
              const name = `${trackName(file)} #${file.segment_no}`;
              const canWatch = isPlayable(file);
              const isAudio = file.kind === "audio";
              const style = STATUS_STYLE[file.status];
              return (
                <TableRow
                  key={file.id}
                  data-testid="file-row"
                  data-available={file.available}
                  className={cn(!file.available && "text-muted-foreground")}
                >
                  <TableCell>
                    <span className="flex items-center gap-2 font-medium">
                      <SourceIcon source={file.source} className="text-muted-foreground" />
                      {tr(`source.${file.source}` as "source.camera")}
                      {file.device === "computer" ? null : (
                        <span className="text-xs font-normal text-muted-foreground">
                          {tr(`device.${file.device}` as "device.computer")}
                        </span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell>{tr(`role.${file.role}` as "role.respondent")}</TableCell>
                  <TableCell>
                    <Timecode>{file.segment_no}</Timecode>
                  </TableCell>
                  <TableCell>
                    <Timecode>
                      {file.started_at && startedAt ? formatClock(offsetMs(file.started_at, startedAt)) : "—"}
                    </Timecode>
                  </TableCell>
                  <TableCell>
                    <Timecode>{file.duration_ms !== null ? formatClock(file.duration_ms) : "—"}</Timecode>
                  </TableCell>
                  <TableCell>
                    <Timecode>{file.size_bytes !== null ? formatBytes(file.size_bytes) : "—"}</Timecode>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <span
                        className={cn(
                          "inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
                          style.pill,
                        )}
                      >
                        <span aria-hidden="true" className={cn("size-2 rounded-full", style.dot)} />
                        {t(`status_${file.status}`)}
                      </span>
                      {file.available ? null : (
                        <span className="max-w-56 text-xs whitespace-normal">
                          {file.status === "failed" ? t("unavailableFailed") : t("unavailable")}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1 whitespace-nowrap">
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
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
