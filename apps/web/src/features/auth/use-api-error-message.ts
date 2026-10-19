import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api";

/** Текст ошибки по `code` из переводов (`errors.<code>`), запасной — `errors.unknown`. */
export function useApiErrorMessage() {
  const t = useTranslations("errors");
  return (error: unknown): string => {
    if (error instanceof ApiError && t.has(error.code)) return t(error.code);
    return t("unknown");
  };
}
