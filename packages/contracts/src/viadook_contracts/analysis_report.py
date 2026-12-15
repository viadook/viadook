"""Формат отчёта анализа: `analysis/report.json` и `analysis/transcript.json` (ANALYSIS_FORMAT.md, §6).

Отчёт — то, что читает человек: по каждому этапу интервью один относительный индекс затруднений (0–100) с разложением
на составляющие, список «моментов для просмотра» с причинами и ход разговора. Тексты на русском здесь не хранятся:
причины записаны кодами и числами, надписи собирает интерфейс из файлов переводов.
Индекс сравнивает этапы одного интервью между собой и с нормой самого респондента; это не оценка человека и не эмоция.
"""

import json
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from viadook_contracts.analysis_signals import DOCS_DIR, ModelRef, Provenance

REPORT_VERSION = 1
REPORT_SCHEMA_PATH = DOCS_DIR / "analysis-report.schema.json"
TRANSCRIPT_SCHEMA_PATH = DOCS_DIR / "analysis-transcript.schema.json"

ComponentKey = Literal["hesitation", "words", "voice", "face", "screen"]
MomentKind = Literal[
    "stall",
    "slow_answer",
    "trouble_phrase",
    "voice_tension",
    "brow_tension",
    "look_away",
    "backtrack",
    "positive_phrase",
    "smile",
]
Polarity = Literal["difficulty", "positive"]
StageLevel = Literal["usual", "raised", "high"]
MomentLevel = Literal["weak", "notable", "strong"]
ModuleKey = Literal["audio", "screen", "face", "transcript"]
ModuleState = Literal["used", "skipped", "failed"]
# Причина пропуска: код для интерфейса
ModuleReason = Literal["no_track", "not_installed", "model_missing", "no_ffmpeg", "error", "disabled"]
TranscriptTag = Literal["confusion", "frustration", "positive", "filler"]
Speaker = Literal["respondent", "interviewer"]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ConversationStats(_Strict):
    """Ход разговора на отрезке: кто и сколько говорил, как быстро отвечали, кто кого перебивал."""

    observed_ms: int = Field(ge=0, description="Время без пауз интервью.")
    respondent_talk_ms: int = Field(ge=0)
    interviewer_talk_ms: int = Field(ge=0)
    silence_ms: int = Field(ge=0, description="Никто не говорит.")
    respondent_share: float | None = Field(description="Доля речи респондента среди всей речи; None без речи.")
    respondent_turns: int = Field(ge=0)
    interviewer_turns: int = Field(ge=0)
    longest_respondent_turn_ms: int = Field(ge=0)
    longest_interviewer_turn_ms: int = Field(ge=0)
    answer_count: int = Field(ge=0, description="Сколько раз после реплики ведущего начался ответ.")
    answer_latency_median_ms: int | None
    answer_latency_p90_ms: int | None
    slow_answers: int = Field(ge=0, description="Ответы, начатые позже порога.")
    interviewer_interruptions: int = Field(ge=0, description="Ведущий заговорил поверх респондента.")
    respondent_interruptions: int = Field(ge=0, description="Респондент заговорил поверх ведущего.")


class ComponentScore(_Strict):
    key: ComponentKey
    score: float | None = Field(description="0–100; None — по этой составляющей данных нет.")
    trust: float = Field(
        ge=0,
        le=1,
        description="Доверие к составляющей как к признаку затруднения (параметр оценки).",
    )
    coverage: float = Field(ge=0, le=1, description="Доля времени этапа, по которой есть данные.")
    details: dict[str, float | None] = Field(description="Исходные числа, из которых получен балл (для проверки).")


class StageInsight(_Strict):
    stage_id: str
    path: list[str]
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    duration_ms: int = Field(ge=0)
    index: float | None = Field(description="Индекс затруднений 0–100 относительно других этапов этого интервью.")
    level: StageLevel | None
    confidence: float = Field(
        ge=0,
        le=1,
        description="Сколько данных стоит за индексом (охват составляющих и время).",
    )
    insufficient_data: bool
    components: list[ComponentScore]
    conversation: ConversationStats
    event_counts: dict[str, int] = Field(description="Вид момента → сколько таких моментов в этапе.")
    moment_ids: list[str] = Field(description="Моменты этапа по убыванию значимости.")


class MomentSignal(_Strict):
    """Одно наблюдение внутри момента: что именно заметили, где и насколько сильно."""

    kind: MomentKind
    strength: float = Field(ge=0, le=1)
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    params: dict[str, float | str | None] = Field(
        description="Числа и цитаты для подписи (секунды, фраза, отклонение)."
    )


class Moment(_Strict):
    id: str
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    stage_id: str | None
    polarity: Polarity
    score: float = Field(
        ge=0,
        le=1,
        description="Значимость: чем больше независимых признаков и чем они сильнее, тем выше.",
    )
    level: MomentLevel
    modalities: list[Literal["behavior", "speech", "voice", "face", "screen"]]
    signals: list[MomentSignal]
    respondent_quote: str | None = Field(description="Что респондент говорил в это время (из расшифровки).")
    interviewer_question: str | None = Field(description="Последняя реплика ведущего перед моментом.")
    mark_ids: list[str] = Field(description="Метки интервьюера рядом: что в этот момент происходило.")


class Series(_Strict):
    """Посекундные ряды для графика над видео. Индекс = секунда от начала интервью; null — данных нет или пауза."""

    step_ms: Literal[1000] = 1000
    difficulty: list[float | None] = Field(description="Сводный уровень затруднений 0–100.")
    components: dict[str, list[float | None]] = Field(description="По составляющим, 0–100.")
    respondent_speech: list[float | None] = Field(description="Доля секунды, когда говорит респондент.")
    interviewer_speech: list[float | None]
    screen_activity: list[float | None] = Field(description="Доля изменившейся картинки экрана.")
    tracks: dict[str, list[float | None]] = Field(
        default_factory=dict,
        description="Посекундные дорожки наблюдаемых признаков (бихейвиорограмма): ключ → ряд по секундам.",
    )
    events: dict[str, list[int]] = Field(
        default_factory=dict,
        description="Точечные события на шкале времени: ключ → список offset_ms.",
    )


class ModuleStatus(_Strict):
    key: ModuleKey
    state: ModuleState
    reason: ModuleReason | None = None
    detail: str | None = None


class InsightReport(_Strict):
    schema_version: Literal[1] = 1
    interview_id: str
    generated_at: str = Field(description="ISO 8601, UTC.")
    duration_ms: int = Field(ge=0)
    language: str
    overall: ConversationStats
    stages: list[StageInsight]
    moments: list[Moment] = Field(description="По времени. Для списка по значимости — сортировать по `score`.")
    top_moment_ids: list[str] = Field(description="Самые значимые моменты затруднений (до 10).")
    positive_moment_ids: list[str] = Field(description="Самые заметные положительные моменты (до 5).")
    series: Series
    modules: list[ModuleStatus]
    provenance: Provenance


class TranscriptHit(_Strict):
    kind: Literal["confusion", "frustration", "positive"]
    phrase: str
    offset_ms: int = Field(ge=0)


class TranscriptSegment(_Strict):
    track_id: str
    speaker: Speaker
    offset_ms: int = Field(ge=0)
    end_offset_ms: int = Field(ge=0)
    text: str
    confidence: float = Field(ge=0, le=1)
    hits: list[TranscriptHit] = Field(default_factory=list)
    fillers: int = Field(default=0, ge=0, description="Слов-паразитов и повторов в реплике.")


class Transcript(_Strict):
    schema_version: Literal[1] = 1
    interview_id: str
    language: str
    model: ModelRef
    segments: list[TranscriptSegment]


def _schema(model: type[BaseModel], title: str) -> dict[str, Any]:
    schema = model.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["title"] = title
    return schema


def write_schemas(
    report_path: Path = REPORT_SCHEMA_PATH,
    transcript_path: Path = TRANSCRIPT_SCHEMA_PATH,
) -> None:
    for path, model, title in (
        (report_path, InsightReport, "viadook analysis report (analysis/report.json)"),
        (
            transcript_path,
            Transcript,
            "viadook analysis transcript (analysis/transcript.json)",
        ),
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(_schema(model, title), ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )


if __name__ == "__main__":
    write_schemas()
    print(f"written {REPORT_SCHEMA_PATH}\nwritten {TRANSCRIPT_SCHEMA_PATH}")
