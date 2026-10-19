import { useTranslations } from "next-intl";

type TrackLike = { role: string; device: string; source: string };

/** «Респондент · камера»; для не-компьютера добавляется устройство: «Респондент · камера (Телефон)». */
export function useTrackName() {
  const t = useTranslations("results");
  return (track: TrackLike): string => {
    const role = t(`role.${track.role}` as "role.respondent");
    const source = t(`trackName.${track.source}` as "trackName.camera");
    const base = `${role} · ${source}`;
    return track.device === "computer"
      ? base
      : `${base} (${t(`device.${track.device}` as "device.computer")})`;
  };
}
