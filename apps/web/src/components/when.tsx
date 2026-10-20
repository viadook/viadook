"use client";

import { useFormatWhen } from "@/lib/use-format-when";

/** Относительная дата (`<time>`); полная дата и время — в подсказке. */
export function When({ iso, className }: { iso: string; className?: string }) {
  const formatWhen = useFormatWhen();
  const { text, title } = formatWhen(iso);
  return (
    <time dateTime={iso} title={title} className={className}>
      {text}
    </time>
  );
}
