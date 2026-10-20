import { Camera, type LucideIcon, Mic, Monitor } from "lucide-react";
import type { Source } from "@/api/generated/types.gen";
import { cn } from "@/lib/utils";

const ICONS: Record<Source, LucideIcon> = {
  camera: Camera,
  microphone: Mic,
  screen: Monitor,
};

/** Иконка источника данных (камера, микрофон, экран); подпись всегда даёт рядом текст или aria-label. */
export function SourceIcon({ source, className }: { source: Source; className?: string }) {
  const Icon = ICONS[source];
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
}
