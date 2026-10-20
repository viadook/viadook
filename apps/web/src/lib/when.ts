/** Относительная дата для списков: «сегодня 12:25», «вчера», иначе «20 окт.». Чистая функция — формат подставляет вызывающий. */
export type When = { kind: "today" } | { kind: "yesterday" } | { kind: "date"; sameYear: boolean };

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function describeWhen(date: Date, now: Date): When {
  // Сравниваем календарные дни в часовом поясе пользователя; разница считается по полуночам, а не по 24 часам
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (diffDays === 0) return { kind: "today" };
  if (diffDays === 1) return { kind: "yesterday" };
  return { kind: "date", sameYear: date.getFullYear() === now.getFullYear() };
}
