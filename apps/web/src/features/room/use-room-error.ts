import { useTranslations } from "next-intl";
import { ApiError } from "@/lib/api";

/** Текст ошибки комнаты: сначала `room.errors.<code>`, затем общие `errors.<code>`. */
export function useRoomErrorMessage() {
  const own = useTranslations("room.errors");
  const common = useTranslations("errors");
  return (error: unknown): string => {
    if (error instanceof ApiError) {
      if (own.has(error.code)) return own(error.code);
      if (common.has(error.code)) return common(error.code);
    }
    return common("unknown");
  };
}
