import { useFormatter, useTranslations } from "next-intl";
import { describeWhen } from "@/lib/when";

/** Текст относительной даты и полная дата для подсказки (`title`). */
export function useFormatWhen() {
  const t = useTranslations("common.when");
  const format = useFormatter();
  return (iso: string, now: Date = new Date()) => {
    const date = new Date(iso);
    const when = describeWhen(date, now);
    const title = format.dateTime(date, { dateStyle: "long", timeStyle: "short" });
    switch (when.kind) {
      case "today":
        return { text: t("today", { time: format.dateTime(date, { timeStyle: "short" }) }), title };
      case "yesterday":
        return { text: t("yesterday"), title };
      case "date":
        return {
          text: format.dateTime(
            date,
            when.sameYear
              ? { day: "numeric", month: "short" }
              : { day: "numeric", month: "short", year: "numeric" },
          ),
          title,
        };
    }
  };
}
