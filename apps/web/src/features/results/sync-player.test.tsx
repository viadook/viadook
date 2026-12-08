import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import messages from "../../../messages/ru.json";
import { SyncPlayer } from "./sync-player";
import type { Track } from "./timeline";

const tracks: Track[] = [
  {
    key: "camera",
    role: "respondent",
    device: "computer",
    source: "camera",
    kind: "video",
    segments: [
      { fileId: "camera-1", segmentNo: 1, offsetMs: 0, durationMs: 5000 },
      { fileId: "camera-2", segmentNo: 2, offsetMs: 5000, durationMs: 5000 },
    ],
  },
  {
    key: "audio",
    role: "respondent",
    device: "computer",
    source: "microphone",
    kind: "audio",
    segments: [{ fileId: "audio-1", segmentNo: 1, offsetMs: 0, durationMs: 10_000 }],
  },
];

function renderPlayer(audioKeys: string[]) {
  const { container } = render(
    <NextIntlClientProvider locale="ru" messages={messages}>
      <TooltipProvider>
        <SyncPlayer
          interviewId="review"
          tracks={tracks}
          totalMs={10_000}
          pauses={[]}
          marks={[]}
          mainKey="camera"
          onMainChange={vi.fn()}
          audioKeys={audioKeys}
          onAudioToggle={vi.fn()}
          side={() => null}
        />
      </TooltipProvider>
    </NextIntlClientProvider>,
  );
  return { video: container.querySelector("video"), audio: container.querySelector("audio") };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps all tracks at the same time until a slow active track has playable data", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  let audioReady = true;
  const active = new Set<HTMLMediaElement>();
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    return this.tagName === "VIDEO" || audioReady ? 4 : 2;
  });
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (this: HTMLMediaElement) {
    return !active.has(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    active.add(this);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
    active.delete(this);
  });

  const { video, audio } = renderPlayer(["audio"]);
  fireEvent.click(screen.getByRole("button", { name: "Воспроизвести" }));
  act(() => vi.advanceTimersByTime(1300));
  expect(screen.getByTestId("player-time")).toHaveTextContent("00:01 / 00:10");

  audioReady = false;
  act(() => vi.advanceTimersByTime(2200));
  expect(screen.getByTestId("player-time")).toHaveTextContent("00:01 / 00:10");
  expect(video?.paused).toBe(true);

  audioReady = true;
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByTestId("player-time")).toHaveTextContent("00:02 / 00:10");
  expect(video?.paused).toBe(false);
  expect(audio?.paused).toBe(false);
});

it("starts media from the user gesture even when the browser has not buffered it yet", () => {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  renderPlayer(["audio"]);
  fireEvent.click(screen.getByRole("button", { name: "Воспроизвести" }));
  expect(play).toHaveBeenCalled();
  expect(screen.getByText("Плеер загружает дорожки…")).toBeInTheDocument();
  expect(screen.getByTestId("player-time")).toHaveTextContent("00:00 / 00:10");
});

it("retries uncached files and seeks to a later cached segment, including when audio is muted", async () => {
  const media = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "video/webm" } });
  const fetchFile = vi.fn<typeof fetch>().mockResolvedValueOnce(media()).mockRejectedValueOnce(new Error());
  fetchFile.mockImplementation(async () => media());
  vi.stubGlobal("fetch", fetchFile);
  const localUrl = vi
    .fn()
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second")
    .mockReturnValueOnce("blob:audio");
  const revokeUrl = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, { createObjectURL: localUrl, revokeObjectURL: revokeUrl }),
  );

  const { video } = renderPlayer([]);
  fireEvent.click(screen.getByRole("button", { name: "Загрузить всю запись" }));
  fireEvent.click(await screen.findByRole("button", { name: "Повторить загрузку" }));
  await screen.findByText("Запись загружена в этой вкладке");

  expect(fetchFile.mock.calls.map(([url]) => url)).toEqual(
    ["camera-1", "audio-1", "camera-2", "audio-1"].map((id) => `/api/v1/interviews/review/files/${id}`),
  );
  await waitFor(() => expect(video).toHaveAttribute("src", "blob:first"));
  fireEvent.click(screen.getByRole("button", { name: "Вперёд на 5 секунд" }));
  expect(video).toHaveAttribute("src", "blob:second");
});
