import type { LossReason } from "@/api/generated/types.gen";

const KNOWN: readonly LossReason[] = [
  "user_stopped",
  "muted",
  "device_error",
  "disconnected",
  "left",
  "permission_revoked",
  "unknown",
];

/** Код причины потери источника → ключ перевода; всё незнакомое считаем `unknown`. */
export function lossReasonKey(reason: string | null | undefined): LossReason {
  return KNOWN.find((known) => known === reason) ?? "unknown";
}
