import { type Room, Track } from "livekit-client";
import type { SourceStream } from "./recording-manager";

const LIVEKIT_SOURCE: Record<string, Track.Source> = {
  camera: Track.Source.Camera,
  microphone: Track.Source.Microphone,
  screen: Track.Source.ScreenShare,
};

function liveTrack(room: Room, source: string): MediaStreamTrack | null {
  const livekitSource = LIVEKIT_SOURCE[source];
  if (livekitSource === undefined) return null;
  const publication = room.localParticipant.getTrackPublication(livekitSource);
  const track = publication?.track?.mediaStreamTrack;
  if (!publication || publication.isMuted || !track || track.readyState !== "live") return null;
  return track;
}

/**
 * Источник можно писать: публикация есть, не выключена (mute), дорожка живая. Выключение глушит только дорожку
 * LiveKit, а не наш клон, поэтому запись выключенного источника надо останавливать самим.
 */
export function sourceIsLive(room: Room, source: string): boolean {
  return liveTrack(room, source) !== null;
}

/**
 * Поток источника для записи на устройстве. Берём клоны дорожек LiveKit: остановка записи не
 * затрагивает передачу в комнату. В файл камеры добавляем звук микрофона — по нему сервер
 * совмещает файл со шкалой интервью (RECORDING_AND_SYNC.md).
 */
export function sourceStream(room: Room, source: string): SourceStream | null {
  const main = liveTrack(room, source);
  if (!main) return null;
  const clones: MediaStreamTrack[] = [main.clone()];
  const isVideo = source !== "microphone";
  let hasSyncAudio = !isVideo;
  if (isVideo && source === "camera") {
    const mic = liveTrack(room, "microphone");
    if (mic) {
      clones.push(mic.clone());
      hasSyncAudio = true;
    }
  }
  return {
    source,
    kind: isVideo ? "video" : "audio",
    stream: new MediaStream(clones),
    hasSyncAudio,
    release: () => {
      for (const clone of clones) clone.stop();
    },
  };
}
