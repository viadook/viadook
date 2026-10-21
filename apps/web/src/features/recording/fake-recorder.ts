/** Минимальная замена MediaRecorder для тестов: события вызывает тест. */
export class FakeRecorder {
  state: "inactive" | "recording" = "inactive";
  onstart: (() => void) | null = null;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  timeslice: number | undefined;

  start(timeslice?: number) {
    this.timeslice = timeslice;
    this.state = "recording";
    this.onstart?.();
  }

  emit(bytes: number) {
    this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
  }

  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}

/** Фабрика для `recorderFactory`; созданные рекордеры доступны в `created`. */
export function fakeRecorders() {
  const created: FakeRecorder[] = [];
  const factory = () => {
    const recorder = new FakeRecorder();
    created.push(recorder);
    return recorder as unknown as MediaRecorder;
  };
  return { created, factory };
}
