"use client";

import { RoomContext, useLocalParticipant } from "@livekit/components-react";
import type { Room } from "livekit-client";
import { Mic, MicOff, Video, VideoOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

function Toggles() {
  const t = useTranslations("room.media");
  const { localParticipant, isCameraEnabled, isMicrophoneEnabled } = useLocalParticipant();

  const items = [
    {
      key: "camera",
      on: isCameraEnabled,
      label: isCameraEnabled ? t("cameraOff") : t("cameraOn"),
      icons: [Video, VideoOff],
      toggle: () => localParticipant.setCameraEnabled(!isCameraEnabled),
    },
    {
      key: "microphone",
      on: isMicrophoneEnabled,
      label: isMicrophoneEnabled ? t("microphoneOff") : t("microphoneOn"),
      icons: [Mic, MicOff],
      toggle: () => localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled),
    },
  ] as const;

  return (
    <div className="flex items-center gap-1" role="toolbar" aria-label={t("title")}>
      {items.map((item) => {
        const Icon = item.on ? item.icons[0] : item.icons[1];
        return (
          <Tooltip key={item.key}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant={item.on ? "ghost" : "outline"}
                data-testid={`media-${item.key}`}
                data-on={item.on ? "true" : "false"}
                aria-label={item.label}
                onClick={() => void item.toggle().catch(() => undefined)}
              >
                <Icon aria-hidden="true" className={item.on ? undefined : "text-destructive"} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{item.label}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Кнопки «Моя камера» и «Мой микрофон» интервьюера: респондент видит и слышит его, пока они включены. */
export function MediaToggles({ room }: { room: Room | null }) {
  if (!room) return null;
  return (
    <RoomContext.Provider value={room}>
      <Toggles />
    </RoomContext.Provider>
  );
}
