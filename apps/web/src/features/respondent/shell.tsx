import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { LogoMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { cn } from "@/lib/utils";

/** Шаги пути респондента: согласие, проверка источников, ожидание начала. */
export type RespondentStep = "consent" | "check" | "ready";

const STEPS: readonly RespondentStep[] = ["consent", "check", "ready"];

/** Шапка страницы респондента: знак продукта и название интервью — тихо, без навигации исследователя. */
export function RespondentHeader({ title }: { title?: string }) {
  return (
    <header className="flex items-center gap-3">
      <LogoMark className="size-7" />
      {title ? (
        <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{title}</p>
      ) : (
        <span className="flex-1" />
      )}
      <ThemeToggle />
    </header>
  );
}

/** Крошечный индикатор шагов «Согласие — Проверка — Готово»; `done` — все шаги пройдены. */
export function Steps({ current, done = false }: { current: RespondentStep; done?: boolean }) {
  const t = useTranslations("respondent.steps");
  const currentIndex = STEPS.indexOf(current);
  return (
    <nav aria-label={t("label")}>
      <ol className="flex items-center gap-2 text-xs">
        {STEPS.map((step, index) => {
          const passed = done || index < currentIndex;
          const active = !done && index === currentIndex;
          return (
            <li
              key={step}
              aria-current={active ? "step" : undefined}
              className={cn(
                "flex items-center gap-2",
                active ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {index > 0 ? <span aria-hidden="true" className="h-px w-6 bg-border" /> : null}
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-5 items-center justify-center rounded-full border text-xs tabular-nums",
                  active && "border-primary bg-primary text-primary-foreground",
                  passed && "border-transparent bg-status-live-soft text-foreground",
                )}
              >
                {passed ? <Check className="size-3" /> : index + 1}
              </span>
              {t(step)}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Каркас экрана респондента: шапка, шаги (если есть) и содержимое. */
export function RespondentShell({
  title,
  step,
  done,
  wide = false,
  children,
}: {
  title?: string;
  step?: RespondentStep;
  done?: boolean;
  /** Широкий экран — для видеосвязи; остальные шаги остаются узкой колонкой. */
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      <div className="mx-auto flex w-full max-w-140 flex-col gap-6">
        <RespondentHeader title={title} />
        {step ? <Steps current={step} done={done} /> : null}
      </div>
      <div className={cn("mx-auto flex w-full flex-col gap-6", wide ? "max-w-3xl" : "max-w-140")}>
        {children}
      </div>
    </>
  );
}
