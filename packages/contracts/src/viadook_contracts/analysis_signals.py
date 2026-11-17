"""Формат результатов анализа состояния респондента (docs/architecture/ANALYSIS_FORMAT.md).

Два файла рядом с записями интервью, оба строгие (лишние поля запрещены), время — `offset_ms` из `manifest.json`:
* `analysis/<модель>.jsonl` — сигналы модели по окнам времени (`SignalRecord`, по строке на окно);
* `analysis/assessment.json` — итоговая оценка (`Assessment`): состояние по окнам, эпизоды, сводки, происхождение.

Оценка не называет эмоции. Основные шкалы — валентность и возбуждение (−1…1); главное для читателя — эпизоды отклонения
от собственной нормы респондента и сведения о качестве данных. Если данных мало, окно помечается `abstain`, а не нулём.
JSON Schema пересобирается командой `make analysis-schemas`.
"""

import json
import math
from pathlib import Path
from typing import Any, Literal, NamedTuple

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SCHEMA_VERSION = 1
DOCS_DIR = Path(__file__).resolve().parent / "schemas"
SIGNALS_SCHEMA_PATH = DOCS_DIR / "analysis-signals.schema.json"
ASSESSMENT_SCHEMA_PATH = DOCS_DIR / "analysis-assessment.schema.json"

Modality = Literal["face", "voice", "speech", "text", "screen"]
QualityFlag = Literal[
    "face_not_found",
    "face_small",
    "blur",
    "low_light",
    "interviewer_speaking",
    "noise",
    "dropped_frames",
    "clipping",
    "other",
]
EpisodeKind = Literal["valence_drop", "valence_rise", "arousal_rise", "arousal_drop"]


class SignalSpec(NamedTuple):
    unit: str
    low: float
    high: float
    description: str


# Известные сигналы. Остальные допустимы только с префиксом `x.` (расширения конкретной модели, без проверки диапазона).
SIGNALS: dict[str, SignalSpec] = {
    "valence": SignalSpec(
        "",
        -1,
        1,
        "Валентность: от неприятного (−1) к приятному (+1). Оценка модели или слияния.",
    ),
    "arousal": SignalSpec("", -1, 1, "Возбуждение: от спокойного (−1) к активному (+1)."),
    "head.yaw": SignalSpec("градусы", -180, 180, "Поворот головы влево-вправо."),
    "head.pitch": SignalSpec("градусы", -180, 180, "Наклон головы вверх-вниз."),
    "head.roll": SignalSpec("градусы", -180, 180, "Наклон головы к плечу."),
    "face.size_ratio": SignalSpec("доля кадра", 0, 1, "Высота лица относительно высоты кадра."),
    "voice.f0_hz": SignalSpec("Гц", 0, 1000, "Основной тон; в безголосых окнах не задаётся."),
    "voice.rms_db": SignalSpec("дБFS", -120, 0, "Громкость окна."),
    "voice.jitter": SignalSpec("доля", 0, 1, "Дрожание основного тона."),
    "voice.speech_rate": SignalSpec("слогов/с", 0, 20, "Темп речи."),
    "voice.pause_ratio": SignalSpec("доля окна", 0, 1, "Доля окна без речи."),
    "speech.active": SignalSpec("вероятность", 0, 1, "Идёт ли речь респондента (VAD)."),
    "text.sentiment": SignalSpec("", -1, 1, "Тональность произнесённого текста."),
    "face.presence": SignalSpec("доля окна", 0, 1, "Доля кадров окна, где найдено лицо."),
    "screen.activity": SignalSpec("доля кадра", 0, 1, "Доля картинки экрана, изменившаяся за окно."),
}
# Семейства с переменной частью имени: `au.AU12` (интенсивность лицевой единицы), `blendshape.jawOpen` (MediaPipe).
SIGNAL_PREFIXES: dict[str, SignalSpec] = {
    "au.": SignalSpec("балл FACS", 0, 5, "Интенсивность лицевой единицы."),
    "blendshape.": SignalSpec("", 0, 1, "Коэффициент blendshape (MediaPipe Face Landmarker)."),
}
EXTENSION_PREFIX = "x."


def signal_spec(name: str) -> SignalSpec | None:
    if name in SIGNALS:
        return SIGNALS[name]
    for prefix, spec in SIGNAL_PREFIXES.items():
        if name.startswith(prefix) and len(name) > len(prefix):
            return spec
    return None


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SignalRecord(_Strict):
    """Одно окно сигналов одной модели: строка файла `analysis/<модель>.jsonl`."""

    schema_version: Literal[1] = 1
    track_id: str = Field(description="`tracks[].id` из manifest.json: файл, из которого взяты сигналы.")
    modality: Modality
    model: str = Field(min_length=1)
    model_version: str = Field(min_length=1)
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    signals: dict[str, float | None] = Field(
        description="Имя → значение. Допустимые имена — в ANALYSIS_FORMAT.md; None — не удалось измерить."
    )
    quality: float = Field(ge=0, le=1, description="Насколько можно доверять окну; 0 — данных нет.")
    quality_flags: list[QualityFlag] = Field(default_factory=list)
    abstain: bool = Field(
        default=False,
        description="Модель воздержалась: окно не должно участвовать в оценке.",
    )

    @field_validator("signals")
    @classmethod
    def _known_names_and_ranges(cls, signals: dict[str, float | None]) -> dict[str, float | None]:
        for name, value in signals.items():
            if name.startswith(EXTENSION_PREFIX):
                if value is not None and not math.isfinite(value):
                    raise ValueError(f"signal {name} is not finite")
                continue
            spec = signal_spec(name)
            if spec is None:
                raise ValueError(f"unknown signal {name!r}: use the x. prefix for model-specific signals")
            if value is not None and not (math.isfinite(value) and spec.low <= value <= spec.high):
                raise ValueError(f"signal {name}={value} is outside [{spec.low}, {spec.high}]")
        return signals

    @model_validator(mode="after")
    def _window(self) -> "SignalRecord":
        if self.end_offset_ms <= self.offset_ms:
            raise ValueError("end_offset_ms must be greater than offset_ms")
        return self


class Estimate(_Strict):
    value: float = Field(ge=-1, le=1)
    confidence: float = Field(ge=0, le=1, description="Уверенность в значении после слияния и калибровки.")
    z: float | None = Field(description="Отклонение от собственной нормы респондента в робастных σ; None без нормы.")


class Window(_Strict):
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    state: Literal["observed", "abstain"]
    valence: Estimate | None
    arousal: Estimate | None
    quality: float = Field(ge=0, le=1)
    quality_flags: list[QualityFlag]
    stage_id: str | None = Field(description="Самый глубокий этап сценария в этом окне.")
    in_pause: bool = Field(description="Окно попало в паузу интервью; такие окна не оцениваются.")


class Evidence(_Strict):
    """На что опирается утверждение: сигнал, модальность, интервал."""

    signal: str
    modality: Modality
    track_id: str
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    mean: float | None
    z: float | None


class Episode(_Strict):
    """Отрезок, где наблюдаемое состояние заметно отклонилось от нормы респондента."""

    id: str
    kind: EpisodeKind
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    peak_z: float = Field(description="Наибольшее по модулю отклонение внутри эпизода (со знаком).")
    strength: float = Field(
        ge=0,
        le=1,
        description="Сила от 0 до 1 с учётом глубины, длительности и уверенности.",
    )
    confidence: float = Field(ge=0, le=1)
    stage_id: str | None
    mark_ids: list[str] = Field(description="Метки интервьюера рядом (в пределах ±2 с): что в этот момент происходило.")
    evidence: list[Evidence]
    wording: str = Field(description="Осторожная формулировка для людей; не называет эмоцию.")


class Coverage(_Strict):
    observed_ms: int = Field(ge=0)
    abstained_ms: int = Field(ge=0)
    paused_ms: int = Field(ge=0)
    observed_ratio: float = Field(ge=0, le=1, description="Доля непаузной части, по которой есть оценка.")


class Summary(_Strict):
    coverage: Coverage
    mean_valence: float | None = Field(description="Среднее по окнам с оценкой; None, если оценённых окон нет.")
    mean_arousal: float | None
    episode_counts: dict[str, int]
    top_episode_ids: list[str] = Field(description="Моменты для просмотра по убыванию силы.")


class StageSummary(_Strict):
    stage_id: str
    path: list[str]
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    summary: Summary


class ModelRef(_Strict):
    name: str
    version: str
    modality: Modality
    task: str = Field(description="Что даёт модель: например, 'blendshapes', 'valence_arousal', 'vad'.")
    license: str | None
    trained_on: str | None
    calibrated: bool = Field(
        description="Проходила ли выходная уверенность калибровку (температурное масштабирование)."
    )


class Provenance(_Strict):
    pipeline: str
    pipeline_version: str
    generated_at: str = Field(description="ISO 8601, UTC.")
    manifest_sha256: str = Field(description="Контрольная сумма manifest.json, по которому считали.")
    models: list[ModelRef]
    config: dict[str, Any] = Field(description="Все параметры слияния и эпизодов: оценку можно повторить.")
    analysis_consent: bool | None = Field(description="Дал ли респондент согласие на анализ; None — не фиксировалось.")


class Assessment(_Strict):
    schema_version: Literal[1] = 1
    interview_id: str
    respondent_track_ids: list[str]
    windows: list[Window]
    episodes: list[Episode]
    summary: Summary
    stages: list[StageSummary]
    limitations: list[str] = Field(description="Что результат не означает; выводится рядом с любым показом оценки.")
    provenance: Provenance


LIMITATIONS = [
    "Оценка описывает наблюдаемые сигналы (лицо, голос, речь), а не чувства человека: одно и то же выражение бывает "
    "при разных состояниях.",
    "Отклонения считаются от собственной нормы респондента на этом интервью; людей между собой по ним не сравнивают.",
    "Окна с плохим качеством данных не оцениваются. Пустое место на шкале — «не знаем», а не «спокоен».",
    "Результат подсказывает, какие моменты посмотреть. Решения о человеке на его основе принимать нельзя.",
]


def signals_json_schema() -> dict[str, Any]:
    schema = SignalRecord.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "viadook analysis signal record (one line of analysis/<model>.jsonl)"
    schema["x-known-signals"] = {
        **{
            name: {
                "unit": s.unit,
                "min": s.low,
                "max": s.high,
                "description": s.description,
            }
            for name, s in SIGNALS.items()
        },
        **{
            f"{prefix}*": {
                "unit": s.unit,
                "min": s.low,
                "max": s.high,
                "description": s.description,
            }
            for prefix, s in SIGNAL_PREFIXES.items()
        },
    }
    return schema


def assessment_json_schema() -> dict[str, Any]:
    schema = Assessment.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = "viadook analysis assessment (analysis/assessment.json)"
    return schema


def _text(schema: dict[str, Any]) -> str:
    return json.dumps(schema, ensure_ascii=False, indent=2) + "\n"


if __name__ == "__main__":
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    SIGNALS_SCHEMA_PATH.write_text(_text(signals_json_schema()), encoding="utf-8", newline="\n")
    ASSESSMENT_SCHEMA_PATH.write_text(_text(assessment_json_schema()), encoding="utf-8", newline="\n")
    print(f"written {SIGNALS_SCHEMA_PATH}\nwritten {ASSESSMENT_SCHEMA_PATH}")
