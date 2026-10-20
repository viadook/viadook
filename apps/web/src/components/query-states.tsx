"use client";

import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useApiErrorMessage } from "@/features/auth/use-api-error-message";
import { cn } from "@/lib/utils";

/** Заглушка таблицы или карточки, пока грузятся данные. */
export function ListSkeleton({ rows = 4, rowClassName = "h-10" }: { rows?: number; rowClassName?: string }) {
  const t = useTranslations("common");
  return (
    <div className="flex flex-col gap-2" role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: статичная заглушка
        <Skeleton key={i} className={cn("w-full", rowClassName)} />
      ))}
    </div>
  );
}

/** Ошибка загрузки по `code` из ответа API и кнопка «Повторить». */
export function ErrorAlert({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const t = useTranslations("common");
  const errorMessage = useApiErrorMessage();
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-3">
        {errorMessage(error)}
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            {t("retry")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** «Показать ещё» для курсорных списков. */
export function LoadMore({
  hasNextPage,
  isFetching,
  onClick,
}: {
  hasNextPage: boolean;
  isFetching: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("common");
  if (!hasNextPage) return null;
  return (
    <div className="flex justify-center">
      <Button variant="outline" onClick={onClick} disabled={isFetching}>
        {isFetching ? t("loading") : t("showMore")}
      </Button>
    </div>
  );
}
