import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resultUrls } from "./queries";
import type { Track } from "./timeline";

const PROGRESS_INTERVAL_MS = 250;

async function loadFile(url: string, signal: AbortSignal, onProgress: (bytes: number) => void) {
  const response = await fetch(url, { signal, priority: "low", cache: "no-store" });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error("Recording file is unavailable");
  }

  let bytes = 0;
  let lastUpdate = 0;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        const now = performance.now();
        if (now - lastUpdate >= PROGRESS_INTERVAL_MS) {
          onProgress(bytes);
          lastUpdate = now;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  // Blob-URL допускает чтение по диапазонам. Не собираем дорожку в массиве в памяти JavaScript.
  const blob = await new Response(body, { headers: response.headers }).blob();
  if (blob.size === 0) throw new Error("Recording file is empty");
  return blob;
}

/** Кэш принадлежит открытому плееру. Файлы в нём остаются доступны и после отмены загрузки. */
export function usePlaybackCache(interviewId: string, tracks: Track[]) {
  const fileIds = useMemo(() => {
    const segments = tracks.flatMap((track) => track.segments).sort((a, b) => a.offsetMs - b.offsetMs);
    return [...new Set(segments.map((segment) => segment.fileId))];
  }, [tracks]);
  const files = useRef(new Map<string, string>());
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const [currentBytes, setCurrentBytes] = useState(0);
  const [cached, setCached] = useState<ReadonlyMap<string, number>>(() => new Map());

  useEffect(() => {
    const localFiles = files.current;
    return () => {
      request.current?.abort();
      request.current = null;
      for (const url of localFiles.values()) URL.revokeObjectURL(url);
      localFiles.clear();
    };
  }, []);

  const start = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setStatus("loading");
    let failed = false;
    try {
      for (const id of fileIds) {
        if (files.current.has(id)) continue;
        try {
          const blob = await loadFile(resultUrls.file(interviewId, id), signal, (bytes) => {
            if (!signal.aborted) setCurrentBytes(bytes);
          });
          if (signal.aborted) return;
          files.current.set(id, URL.createObjectURL(blob));
          setCached((sizes) => new Map(sizes).set(id, blob.size));
        } catch {
          if (signal.aborted) return;
          failed = true;
        }
        setCurrentBytes(0);
      }
      setStatus(failed ? "error" : "idle");
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setCurrentBytes(0);
    setStatus("idle");
  };

  const getUrl = useCallback((id: string) => files.current.get(id), []);
  const loaded = fileIds.filter((id) => cached.has(id));
  const bytes = loaded.reduce((sum, id) => sum + (cached.get(id) ?? 0), currentBytes);
  return { getUrl, start, cancel, status, loaded: loaded.length, total: fileIds.length, bytes };
}
