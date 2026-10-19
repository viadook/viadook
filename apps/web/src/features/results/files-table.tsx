"use client";

import { useTranslations } from "next-intl";
import type { ResultFileOut } from "@/api/generated/types.gen";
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
        <Table className="text-xs [&_td]:px-1.5 [&_th]:px-1.5">
          <TableHeader>
            <TableRow>
              <TableHead>{t("role")}</TableHead>
              <TableHead>{t("device")}</TableHead>
              <TableHead>{t("source")}</TableHead>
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
              return (
                <TableRow
                  key={file.id}
                  data-testid="file-row"
                  data-available={file.available}
                  className={cn(!file.available && "text-muted-foreground")}
                >
                  <TableCell>{tr(`role.${file.role}` as "role.respondent")}</TableCell>
                  <TableCell>{tr(`device.${file.device}` as "device.computer")}</TableCell>
                  <TableCell>{tr(`source.${file.source}` as "source.camera")}</TableCell>
                  <TableCell>{file.segment_no}</TableCell>
                  <TableCell className="tabular-nums">
                    {file.started_at && startedAt ? formatClock(offsetMs(file.started_at, startedAt)) : "—"}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {file.duration_ms !== null ? formatClock(file.duration_ms) : "—"}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {file.size_bytes !== null ? formatBytes(file.size_bytes) : "—"}
                  </TableCell>
                  <TableCell>
                    {file.available ? (
                      t(`status_${file.status}`)
                    ) : (
                      <span className="flex flex-col">
                        <span>{t(`status_${file.status}`)}</span>
                        <span className="text-xs">
                          {file.status === "failed" ? t("unavailableFailed") : t("unavailable")}
                        </span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1 whitespace-nowrap">
                      {canWatch && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          aria-label={isAudio ? t("listenLabel", { name }) : t("watchLabel", { name })}
                          onClick={() => onWatch(file)}
                        >
                          {isAudio ? t("listen") : t("watch")}
                        </Button>
                      )}
                      {file.available && (
                        <Button asChild variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs">
                          <a
                            href={resultUrls.file(interviewId, file.id, true)}
                            download={file.file_name}
                            aria-label={t("downloadLabel", { name })}
                          >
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
