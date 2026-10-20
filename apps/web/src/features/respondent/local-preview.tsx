"use client";

import {
  RoomAudioRenderer,
  StartAudio,
  useRemoteParticipants,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import { UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

/** Своя камера маленьким окном (зеркало не нужно: это контроль, что картинка идёт). */
export function LocalCameraPreview({ className }: { className?: string }) {
  const t = useTranslations("respondent.running");
  const tracks = useTracks([Track.Source.Camera], { onlySubscribed: false });
  const mine = tracks.find((ref) => ref.participant.isLocal && ref.publication.track);
  if (!mine) return null;
  return (
    <figure
      className={cn("relative w-40 overflow-hidden rounded-md border border-border bg-muted", className)}
    >
      <VideoTrack trackRef={mine} className="aspect-video w-full object-cover" />
      <figcaption className="absolute bottom-0.5 left-0.5 rounded bg-background/85 px-1.5 py-0.5 text-xs">
        {t("preview")}
      </figcaption>
    </figure>
  );
}

/**
 * Видео интервьюера, если он включил камеру. Если камеры нет — спокойная заглушка с именем, чтобы было ясно,
 * что человек на связи; `hideWhenAbsent` прячет блок целиком (на шаге проверки не нужен лишний шум).
 */
export function InterviewerVideo({
  hideWhenAbsent = false,
  className,
}: {
  hideWhenAbsent?: boolean;
  className?: string;
}) {
  const t = useTranslations("respondent.call");
  const tracks = useTracks([Track.Source.Camera], { onlySubscribed: false });
  const remote = useRemoteParticipants();
  const theirs = tracks.find(
    (ref) => !ref.participant.isLocal && ref.publication.track && !ref.publication.isMuted,
  );
  const name = (theirs?.participant ?? remote[0])?.name || t("interviewer");

  if (!theirs && hideWhenAbsent) return null;
  return (
    <div
      data-testid="interviewer-video"
      data-live={theirs ? "true" : "false"}
      className={cn("relative aspect-video w-full overflow-hidden rounded-lg bg-sidebar", className)}
    >
      {theirs ? (
        <VideoTrack trackRef={theirs} className="size-full object-cover" />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-sidebar-foreground">
          <span
            aria-hidden="true"
            className="flex size-14 items-center justify-center rounded-full bg-sidebar-accent text-sidebar-accent-foreground"
          >
            <UserRound className="size-7" />
          </span>
          <p className="text-sm">{remote.length > 0 ? t("noCamera", { name }) : t("notJoined")}</p>
        </div>
      )}
      <span className="absolute bottom-2 left-2 rounded-md bg-background/85 px-2 py-0.5 text-xs text-foreground">
        {name}
      </span>
    </div>
  );
}

/** Окно «звонка»: интервьюер крупно, своя камера маленьким окном в углу — как в обычной видеосвязи. */
export function CallStage() {
  return (
    <div className="relative w-full" data-testid="call-stage">
      <InterviewerVideo />
      <LocalCameraPreview className="absolute right-2 bottom-2 w-28 sm:w-40" />
    </div>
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
