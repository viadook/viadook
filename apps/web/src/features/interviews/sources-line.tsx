"use client";

import { useTranslations } from "next-intl";
import { SourceIcon } from "@/components/source-icon";
import type { DeviceSources } from "@/features/interviews/device-sources";

/** Что нужно от респондента: значки источников и строка «Компьютер: камера, микрофон, экран». */
export function SourcesLine({ devices }: { devices: DeviceSources[] }) {
  const t = useTranslations("interviews");
  if (devices.length === 0) return <span className="text-muted-foreground">—</span>;
  return (
    <ul className="flex flex-col gap-1">
      {devices.map((entry) => (
        <li key={entry.device}>
          {/* Значки и текст в одной строке: в узкой колонке текст переносится под значки */}
          <span className="mr-2 inline-flex items-center gap-1 align-middle text-muted-foreground">
            {entry.sources.map((source) => (
              <SourceIcon key={source} source={source} />
            ))}
          </span>
          {t("sourcesLine", {
            device: t(`device.${entry.device}`),
            sources: entry.sources.map((source) => t(`source.${source}`)).join(", "),
          })}
        </li>
      ))}
    </ul>
  );
}
