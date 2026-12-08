import type {
  AudioCaptureOptions,
  ScreenShareCaptureOptions,
  TrackPublishOptions,
  VideoCaptureOptions,
} from "livekit-client";

/**
 * Параметры публикации источников респондента: лицо — критичные данные, поэтому
 * без simulcast, с высоким битрейтом и приоритетом разрешения над частотой кадров.
 * Имена опций сверены с типами livekit-client 2.23.0 (`options.d.ts`).
 */
export const CAMERA_CAPTURE: VideoCaptureOptions = {
  resolution: { width: 1280, height: 720, frameRate: 30 },
};

export const CAMERA_PUBLISH: TrackPublishOptions = {
  simulcast: false,
  videoCodec: "vp8",
  videoEncoding: { maxBitrate: 5_000_000, maxFramerate: 30 },
  degradationPreference: "maintain-resolution",
};

export const MICROPHONE_CAPTURE: AudioCaptureOptions = {
  echoCancellation: true,
  noiseSuppression: true,
};

export const MICROPHONE_PUBLISH: TrackPublishOptions = { dtx: false };

const SCREEN_FRAME_RATE = 30;

export const SCREEN_CAPTURE: ScreenShareCaptureOptions = {
  contentHint: "detail",
  audio: false,
  // Подсказка браузеру: предлагать «Весь экран». Выбор остаётся за пользователем.
  video: { displaySurface: "monitor" },
  resolution: { width: 1920, height: 1080, frameRate: SCREEN_FRAME_RATE },
};

/**
 * Для экрана в livekit-client битрейт задаётся `screenShareEncoding`: `videoEncoding`
 * относится только к камере (см. `computeVideoEncodings`).
 */
export const SCREEN_PUBLISH: TrackPublishOptions = {
  simulcast: false,
  screenShareEncoding: { maxBitrate: 3_000_000, maxFramerate: SCREEN_FRAME_RATE },
  degradationPreference: "maintain-resolution",
};
