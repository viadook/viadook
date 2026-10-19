import { useFormatter } from "next-intl";

/** Дата и время в локали интерфейса; в API время хранится в UTC. */
export function useFormatDateTime() {
  const format = useFormatter();
  return (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
}

export function useFormatDate() {
  const format = useFormatter();
  return (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });
}
