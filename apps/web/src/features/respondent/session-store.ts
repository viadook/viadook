/** Токен сессии респондента хранится в sessionStorage по ключу ссылки (закрыл вкладку — сессия забыта). */
const keyFor = (linkToken: string) => `ux.respondent.session.${linkToken}`;

export function readSessionToken(linkToken: string): string | null {
  try {
    return window.sessionStorage.getItem(keyFor(linkToken));
  } catch {
    return null;
  }
}

export function saveSessionToken(linkToken: string, sessionToken: string): void {
  try {
    window.sessionStorage.setItem(keyFor(linkToken), sessionToken);
  } catch {
    // хранилище недоступно — сессия живёт до перезагрузки страницы
  }
}

export function clearSessionToken(linkToken: string): void {
  try {
    window.sessionStorage.removeItem(keyFor(linkToken));
  } catch {
    // нечего очищать
  }
}
