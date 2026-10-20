"use client";

import {
  AudioTrack,
  StartAudio,
  type TrackReference,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import { ChevronDown, Volume2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { Source, SourceOut } from "@/api/generated/types.gen";
import { SourceIcon } from "@/components/source-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toInterviewSource } from "@/features/livekit/sources";
import { cn } from "@/lib/utils";

interface Tile {
  key: string;
  local: boolean;
  source: Source;
  ref: TrackReference;
}

const DOT = {
  live: "bg-status-live",
  lost: "bg-destructive",
  absent: "bg-status-waiting",
} as const;

function rank(tile: Tile): number {
  if (tile.local) return 3;
  return tile.source === "camera" ? 0 : 1;
}

/** Плитки потоков: камера и экран респондента, затем своя камера. */
export function useTiles(): Tile[] {
  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], { onlySubscribed: false });
  const tiles = tracks
    .filter((ref) => ref.publication.track)
    .flatMap((ref): Tile[] => {
      const source = toInterviewSource(ref.source);
      if (!source) return [];
      return [
        { key: `${ref.participant.identity}:${ref.source}`, local: ref.participant.isLocal, source, ref },
      ];
    });
  return tiles.sort((a, b) => rank(a) - rank(b));
}

function useTileLabel() {
  const t = useTranslations("room.stage");
  const tn = useTranslations("room.sourceNameLower");
  return (tile: Tile) => (tile.local ? t("self") : t("caption", { source: tn(tile.source) }));
}

interface StageProps {
  sources: SourceOut[];
  /** Плашки поверх сцены: пауза, ошибки подключения. */
  overlay?: React.ReactNode;
}

/** Сцена комнаты: главная плитка по высоте экрана, лента миниатюр и выбор звука. */
export function Stage({ sources, overlay }: StageProps) {
  const t = useTranslations("room.stage");
  const tiles = useTiles();
  const label = useTileLabel();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const main = tiles.find((tile) => tile.key === selectedKey) ?? tiles[0];

  return (
    <section aria-label={t("title")} className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
      {overlay ? <div className="absolute inset-x-4 top-4 z-10 flex flex-col gap-2">{overlay}</div> : null}

      {/* Контейнер задаёт размер по оставшемуся месту; плитка 16:9 вписывается в него без прокрутки */}
      <div className="min-h-0 flex-1 [container-type:size]">
        {main ? (
          <div className="flex size-full items-center justify-center">
            <MainTile tile={main} caption={label(main)} sources={sources} />
          </div>
        ) : (
          <div className="flex size-full items-center justify-center rounded-lg border border-dashed bg-card/60 p-6 text-center text-sm text-muted-foreground">
            {t("empty")}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3">
        {tiles.length > 0 ? (
          <ul className="flex min-w-0 gap-2" aria-label={t("thumbs")}>
            {tiles.map((tile) => (
              <li key={tile.key}>
                <button
                  type="button"
                  data-testid={`thumb-${tile.local ? "self" : tile.source}`}
                  aria-label={t("select", { label: label(tile) })}
                  aria-pressed={tile.key === main?.key}
                  onClick={() => setSelectedKey(tile.key)}
                  className={cn(
                    "relative block aspect-video w-24 overflow-hidden xl:w-32 rounded-md border bg-sidebar outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    tile.key === main?.key && "border-primary ring-2 ring-primary",
                  )}
                >
                  <VideoTrack
                    trackRef={tile.ref}
                    className={cn("size-full", tile.source === "screen" ? "object-contain" : "object-cover")}
                  />
                  <span className="absolute bottom-1 left-1 inline-flex items-center gap-1 rounded bg-background/85 px-1.5 py-0.5 text-xs text-foreground">
                    <SourceIcon source={tile.source} className="size-3" />
                    {tile.local ? t("selfShort") : null}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <span />
        )}
        <AudioControl />
      </div>
    </section>
  );
}

function MainTile({ tile, caption, sources }: { tile: Tile; caption: string; sources: SourceOut[] }) {
  const t = useTranslations("room");
  const server = tile.local ? undefined : sources.find((s) => s.source === tile.source);
  return (
    <figure
      data-testid="tile-main"
      data-source={tile.local ? "self" : tile.source}
      className="relative aspect-video w-[min(100cqw,calc(100cqh*16/9))] overflow-hidden rounded-lg border bg-sidebar"
    >
      <VideoTrack
        trackRef={tile.ref}
        className={cn("size-full", tile.source === "screen" ? "object-contain" : "object-cover")}
      />
      <figcaption className="absolute bottom-3 left-3 inline-flex items-center gap-2 rounded-md bg-background/85 px-2.5 py-1 text-sm text-foreground">
        <SourceIcon source={tile.source} />
        <span>{caption}</span>
        {server ? (
          <>
            <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[server.state])} />
            <span className="text-muted-foreground">{t(`sourceState.${server.state}`)}</span>
          </>
        ) : null}
      </figcaption>
    </figure>
  );
}

/** Выбор звука: слышен один из входящих микрофонов; запись от выбора не зависит. */
export function AudioControl() {
  const t = useTranslations("room.audio");
  const tr = useTranslations("room.sourceNameLower");
  const tracks = useTracks([Track.Source.Microphone], { onlySubscribed: true });
  const remote = tracks.filter((ref) => !ref.participant.isLocal);
  const [chosen, setChosen] = useState<string | null>(null);

  const keyOf = (ref: (typeof remote)[number]) => `${ref.participant.identity}:${ref.source}`;
  const active = remote.find((ref) => keyOf(ref) === chosen) ?? remote[0];
  const optionLabel = (ref: (typeof remote)[number]) =>
    t("option", { source: tr(toInterviewSource(ref.source) ?? "microphone") });

  return (
    <div className="flex min-w-0 items-center gap-2">
      <StartAudio
        label={t("enable")}
        className="inline-flex h-8 items-center rounded-md border bg-background px-3 text-sm font-medium hover:bg-accent"
      />
      {active ? <AudioTrack trackRef={active} /> : null}
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={!active}
                data-testid="audio-picker"
                className="max-w-64"
              >
                <Volume2 aria-hidden="true" />
                <span className="truncate">
                  {active ? t("button", { name: optionLabel(active) }) : t("none")}
                </span>
                <ChevronDown aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{t("note")}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-64">
          <DropdownMenuLabel>{t("menuTitle")}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={active ? keyOf(active) : ""} onValueChange={setChosen}>
            {remote.map((ref) => (
              <DropdownMenuRadioItem key={keyOf(ref)} value={keyOf(ref)}>
                {optionLabel(ref)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-xs text-muted-foreground">{t("note")}</p>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
