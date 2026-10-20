import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Спокойный отдельный экран: значок, заголовок, пояснение. Для конца, ошибок ссылки и «нужен компьютер». */
export function MessageScreen({
  title,
  description,
  icon: Icon,
  tone = "neutral",
  children,
}: {
  title: string;
  description?: string;
  icon?: LucideIcon;
  tone?: "neutral" | "success" | "attention";
  children?: React.ReactNode;
}) {
  return (
    <section className="flex flex-col items-center gap-4 rounded-lg border bg-card px-6 py-10 text-center">
      {Icon ? (
        <span
          aria-hidden="true"
          className={cn(
            "flex size-14 items-center justify-center rounded-full",
            tone === "success" && "bg-status-live-soft text-status-live",
            tone === "attention" && "bg-status-paused-soft text-foreground",
            tone === "neutral" && "bg-muted text-muted-foreground",
          )}
        >
          <Icon className="size-7" />
        </span>
      ) : null}
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold text-balance">{title}</h1>
        {description ? (
          <p className="mx-auto max-w-prose text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </section>
  );
}
