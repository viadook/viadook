"use client";

import { RoomAudioRenderer, StartAudio, useTracks, VideoTrack } from "@livekit/components-react";
import { Track } from "livekit-client";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

/** Своя камера маленьким окном (зеркало не нужно: это контроль, что картинка идёт). */
export function LocalCameraPreview({ className }: { className?: string }) {
  const t = useTranslations("respondent.running");
  const tracks = useTracks([Track.Source.Camera], { onlySubscribed: false });
  const mine = tracks.find((ref) => ref.participant.isLocal && ref.publication.track);
  if (!mine) return null;
  return (
    <figure className={cn("flex w-40 flex-col items-center gap-1", className)}>
      <VideoTrack
        trackRef={mine}
        className="aspect-video w-full rounded-md border border-border bg-muted object-cover"
      />
      <figcaption className="text-xs text-muted-foreground">{t("preview")}</figcaption>
    </figure>
  );
}

/** Голос интервьюера: все входящие аудиодорожки + кнопка, если браузер заблокировал звук. */
export function InterviewerAudio() {
  const t = useTranslations("respondent.audio");
  return (
    <>
      <RoomAudioRenderer />
      <StartAudio
        label={t("enable")}
        className="inline-flex h-10 w-full items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium hover:bg-accent"
      />
    </>
  );
}
