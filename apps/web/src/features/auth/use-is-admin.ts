import { useMe } from "@/features/auth/queries";

/** Скрывает кнопки только для удобства; права проверяет API. */
export function useIsAdmin() {
  return useMe().data?.role === "admin";
}
