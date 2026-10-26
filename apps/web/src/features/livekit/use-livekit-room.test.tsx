import { act, renderHook } from "@testing-library/react";
import { ConnectionState } from "livekit-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type RoomCredentials, useLivekitRoom } from "./use-livekit-room";

const rooms = vi.hoisted(() => [] as { state: string; disconnected: boolean }[]);

vi.mock("livekit-client", async (importOriginal) => {
  const original = await importOriginal<typeof import("livekit-client")>();
  class FakeRoom {
    state = original.ConnectionState.Disconnected;
    disconnected = false;
    constructor() {
      rooms.push(this);
    }
    on() {
      return this;
    }
    removeAllListeners() {
      return this;
    }
    async connect() {
      this.state = original.ConnectionState.Connected;
    }
    async disconnect() {
      this.disconnected = true;
      this.state = original.ConnectionState.Disconnected;
    }
  }
  return { ...original, Room: FakeRoom };
});

const credentials: RoomCredentials = { url: "wss://example.test", token: "t" };

describe("useLivekitRoom", () => {
  beforeEach(() => {
    rooms.length = 0;
  });

  it("создаёт комнату, когда появляются учётные данные", () => {
    const { result } = renderHook((props) => useLivekitRoom(props), { initialProps: { credentials } });
    expect(rooms).toHaveLength(1);
    expect(result.current.room).toBe(rooms[0]);
  });

  it("после снятия учётных данных отключает комнату и не отдаёт её дальше", async () => {
    const { result, rerender } = renderHook((props) => useLivekitRoom(props), {
      initialProps: { credentials: credentials as RoomCredentials | null },
    });
    await act(async () => {});
    expect(result.current.room).toBe(rooms[0]);

    rerender({ credentials: null });
    expect(rooms[0]?.disconnected).toBe(true);
    expect(result.current.room).toBeNull();
    expect(result.current.connectionState).toBe(ConnectionState.Disconnected);
  });

  it("при смене токена сразу отдаёт новую комнату, а не пустое состояние", () => {
    const { result, rerender } = renderHook((props) => useLivekitRoom(props), {
      initialProps: { credentials: credentials as RoomCredentials | null },
    });
    rerender({ credentials: { ...credentials, token: "t2" } });
    expect(rooms).toHaveLength(2);
    expect(rooms[0]?.disconnected).toBe(true);
    expect(result.current.room).toBe(rooms[1]);
  });
});
