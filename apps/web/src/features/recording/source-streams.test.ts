import type { Room } from "livekit-client";
import { describe, expect, it } from "vitest";
import { sourceIsLive, sourceStream } from "./source-streams";

interface FakePublication {
  isMuted: boolean;
  track: { mediaStreamTrack: { readyState: string; clone: () => MediaStreamTrack } } | null;
}

function fakeRoom(publication: FakePublication | undefined): Room {
  return { localParticipant: { getTrackPublication: () => publication } } as unknown as Room;
}

const liveTrack = { readyState: "live", clone: () => ({ stop() {} }) as MediaStreamTrack };

describe("sourceIsLive", () => {
  it("включённый источник с живой дорожкой можно писать", () => {
    expect(
      sourceIsLive(fakeRoom({ isMuted: false, track: { mediaStreamTrack: liveTrack } }), "microphone"),
    ).toBe(true);
  });

  it("выключенный (mute) источник писать нельзя: клон на устройстве сам не глушится", () => {
    const room = fakeRoom({ isMuted: true, track: { mediaStreamTrack: liveTrack } });
    expect(sourceIsLive(room, "microphone")).toBe(false);
    expect(sourceIsLive(room, "camera")).toBe(false);
    expect(sourceStream(room, "microphone")).toBeNull();
  });

  it("пропавшая публикация или кончившаяся дорожка — источник не пишется", () => {
    expect(sourceIsLive(fakeRoom(undefined), "camera")).toBe(false);
    const ended = { readyState: "ended", clone: liveTrack.clone };
    expect(sourceIsLive(fakeRoom({ isMuted: false, track: { mediaStreamTrack: ended } }), "screen")).toBe(
      false,
    );
  });
});
