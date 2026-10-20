import type { Device, Source } from "@/api/generated/types.gen";

export type DeviceSources = { device: Device; sources: Source[] };

const DEVICES: Device[] = ["computer", "phone"];
const SOURCES: Source[] = ["camera", "microphone", "screen"];

/** `required_sources` интервью приходит как свободный JSON: берём только известные устройства и источники. */
export function readDevices(requiredSources: { [key: string]: unknown }): DeviceSources[] {
  const devices = requiredSources.devices;
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { device, sources } = entry as { device?: unknown; sources?: unknown };
    if (!DEVICES.includes(device as Device) || !Array.isArray(sources)) return [];
    return [
      {
        device: device as Device,
        sources: sources.filter((source): source is Source => SOURCES.includes(source as Source)),
      },
    ];
  });
}
