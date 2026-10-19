"use client";

import {
  AudioTrack,
  StartAudio,
  type TrackReference,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { Track } from "livekit-client";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type { Source, SourceOut } from "@/api/generated/types.gen";
import { toInterviewSource } from "@/features/livekit/sources";
import { cn } from "@/lib/utils";
import { SourceChip } from "./source-chips";

interface Tile {
  key: string;
  local: boolean;
  source: Source;
  ref: TrackReference;
}

/** Галерея потоков: главный экран и плитки; клик по плитке увеличивает её. */
export function Gallery({ sources }: { sources: SourceOut[] }) {
  const t = useTranslations("room");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], { onlySubscribed: false });
  const tiles: Tile[] = tracks
    .filter((ref) => ref.publication.track)
    .flatMap((ref) => {
      const source = toInterviewSource(ref.source);
      if (!source) return [];
      return [
        { key: `${ref.participant.identity}:${ref.source}`, local: ref.participant.isLocal, source, ref },
      ];
    });

  const remoteFirst = [...tiles].sort((a, b) => rank(a) - rank(b));
  const main = tiles.find((tile) => tile.key === selectedKey) ?? remoteFirst[0];
  const others = tiles.filter((tile) => tile !== main);

  const label = (tile: Tile) =>
    tile.local ? t("gallery.self") : t("gallery.caption", { source: t(`sourceNameLower.${tile.source}`) });

  if (!main) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
        {t("gallery.empty")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <TileView tile={main} caption={label(main)} sources={sources} large />
      {others.length > 0 ? (
        <ul className="flex flex-wrap gap-3">
          {others.map((tile) => (
            <li key={tile.key} className="w-44">
              <button
                type="button"
                onClick={() => setSelectedKey(tile.key)}
                aria-label={t("gallery.select", { label: label(tile) })}
                className="w-full rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <TileView tile={tile} caption={label(tile)} sources={sources} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("gallery.hint")}</p>
    </div>
  );
}

function rank(tile: Tile): number {
  if (tile.local) return 3;
  return tile.source === "screen" ? 0 : 1;
}

function TileView({
  tile,
  caption,
  sources,
  large = false,
}: {
  tile: Tile;
  caption: string;
  sources: SourceOut[];
  large?: boolean;
}) {
  const t = useTranslations("room");
  const server = tile.local ? undefined : sources.find((s) => s.source === tile.source);
  return (
    <figure className="flex flex-col gap-1" data-testid={`tile-${tile.local ? "self" : tile.source}`}>
      {large ? <span className="text-xs font-medium text-muted-foreground">{t("gallery.main")}</span> : null}
      <VideoTrack
        trackRef={tile.ref}
        className={cn(
          "aspect-video w-full rounded-md border border-border bg-muted",
          large && "max-w-4xl",
          tile.source === "screen" ? "object-contain" : "object-cover",
        )}
      />
      <figcaption className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{caption}</span>
        {server ? <SourceChip source={server} compact /> : null}
      </figcaption>
    </figure>
  );
}

/** Выбор звука: слышен один из входящих микрофонов; запись от выбора не зависит. */
export function AudioPicker() {
  const t = useTranslations("room.audio");
  const tr = useTranslations("room");
  const tracks = useTracks([Track.Source.Microphone], { onlySubscribed: true });
  const remote = tracks.filter((ref) => !ref.participant.isLocal);
  const [chosen, setChosen] = useState<string | null>(null);

  const keyOf = (ref: (typeof remote)[number]) => `${ref.participant.identity}:${ref.source}`;
  const active = remote.find((ref) => keyOf(ref) === chosen) ?? remote[0];

  return (
    <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-medium">{t("title")}</legend>
      {remote.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <div className="flex flex-col gap-1">
          {remote.map((ref) => {
            const key = keyOf(ref);
            const source = toInterviewSource(ref.source) ?? "microphone";
            return (
              <label key={key} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="audio-track"
                  checked={active ? keyOf(active) === key : false}
                  onChange={() => setChosen(key)}
                  className="accent-primary"
                />
                {t("option", { source: tr(`sourceNameLower.${source}`) })}
              </label>
            );
          })}
          {remote.map((ref) =>
            active && keyOf(ref) === keyOf(active) ? <AudioTrack key={keyOf(ref)} trackRef={ref} /> : null,
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("note")}</p>
      <StartAudio
        label={t("enable")}
        className="inline-flex h-8 w-fit items-center rounded-md border border-border bg-background px-3 text-sm font-medium hover:bg-accent"
      />
    </fieldset>
  );
}
