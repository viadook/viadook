/** Совпадение названия с поисковой строкой: без учёта регистра и лишних пробелов; пустой запрос подходит всем. */
export function matchesName(name: string, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return needle === "" || name.toLocaleLowerCase().includes(needle);
}
