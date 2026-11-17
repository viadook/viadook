"""Ход разговора по двум маскам речи (ведущий, респондент): реплики, задержка ответа, перебивания, доля речи.

Маски — кадры по 20 мс на общей шкале интервью; кадры пауз интервью уже обнулены вызывающим кодом, поэтому реплики
рвутся на паузах, а ответ после паузы не считается «поздним».
"""

from dataclasses import dataclass, field

import numpy as np
from viadook_contracts.analysis_report import ConversationStats

from viadook_processing.experimental.audio import FRAME_MS, runs
from viadook_processing.experimental.stats import bool_runs


@dataclass(frozen=True)
class ConversationConfig:
    turn_gap_ms: int = 1000  # речь одного человека с паузой короче этой — одна реплика
    min_turn_ms: int = 300
    max_answer_wait_ms: int = 30_000  # дольше — это уже не ответ на реплику
    slow_answer_ms: int = 5000
    interruption_overlap_ms: int = 800  # короче — «угу» и поддакивание, не перебивание


Span = tuple[int, int]  # [начало, конец) в миллисекундах


@dataclass
class Exchange:
    question_end_ms: int
    answer_start_ms: int

    @property
    def latency_ms(self) -> int:
        return self.answer_start_ms - self.question_end_ms


@dataclass
class Turns:
    respondent: list[Span]
    interviewer: list[Span]
    exchanges: list[Exchange] = field(default_factory=list)
    interviewer_interrupts: list[Span] = field(default_factory=list)  # пересечение: ведущий поверх респондента
    respondent_interrupts: list[Span] = field(default_factory=list)


def mask_to_turns(mask: np.ndarray, config: ConversationConfig) -> list[Span]:
    gap = config.turn_gap_ms // FRAME_MS
    merged: list[list[int]] = []
    for start, end in runs(mask):
        if merged and start - merged[-1][1] <= gap:
            merged[-1][1] = end
        else:
            merged.append([start, end])
    return [(a * FRAME_MS, b * FRAME_MS) for a, b in merged if (b - a) * FRAME_MS >= config.min_turn_ms]


def _overlap(a: Span, b: Span) -> int:
    return max(0, min(a[1], b[1]) - max(a[0], b[0]))


def build_turns(
    respondent_mask: np.ndarray, interviewer_mask: np.ndarray, valid_mask: np.ndarray, config: ConversationConfig
) -> Turns:
    """valid_mask — кадры вне пауз интервью (на общей шкале 20 мс)."""
    size = min(len(respondent_mask), len(interviewer_mask), len(valid_mask))
    res = respondent_mask[:size] & valid_mask[:size]
    inter = interviewer_mask[:size] & valid_mask[:size]
    turns = Turns(mask_to_turns(res, config), mask_to_turns(inter, config))

    invalid_prefix = np.concatenate(([0], np.cumsum(~valid_mask[:size])))

    def has_pause(a_ms: int, b_ms: int) -> bool:
        a, b = a_ms // FRAME_MS, min(size, b_ms // FRAME_MS)
        return b > a and invalid_prefix[b] - invalid_prefix[a] > 0

    for i, question in enumerate(turns.interviewer):
        next_question_start = turns.interviewer[i + 1][0] if i + 1 < len(turns.interviewer) else None
        for answer in turns.respondent:
            if answer[1] <= question[0]:
                continue
            if answer[0] < question[1]:
                if _overlap(question, answer) >= config.interruption_overlap_ms and answer[0] > question[0]:
                    turns.respondent_interrupts.append((answer[0], min(answer[1], question[1])))
                continue  # ответ начался поверх вопроса; задержки нет
            wait = answer[0] - question[1]
            if wait > config.max_answer_wait_ms or has_pause(question[1], answer[0]):
                break
            if next_question_start is not None and next_question_start < answer[0]:
                break  # ведущий заговорил снова раньше ответа
            turns.exchanges.append(Exchange(question[1], answer[0]))
            break
    for answer in turns.respondent:
        for question in turns.interviewer:
            if question[0] > answer[0] and question[0] < answer[1]:
                overlap = _overlap(question, answer)
                if overlap >= config.interruption_overlap_ms:
                    turns.interviewer_interrupts.append((question[0], min(question[1], answer[1])))
    return turns


def conversation_stats(
    respondent_mask: np.ndarray,
    interviewer_mask: np.ndarray,
    valid_mask: np.ndarray,
    turns: Turns,
    start_ms: int,
    end_ms: int,
    config: ConversationConfig,
) -> ConversationStats:
    """Статистика на отрезке [start_ms, end_ms). Реплики и обмены относятся к отрезку по моменту начала."""
    size = min(len(respondent_mask), len(interviewer_mask), len(valid_mask))
    a, b = max(0, start_ms // FRAME_MS), min(size, end_ms // FRAME_MS)
    valid = valid_mask[a:b]
    res = respondent_mask[a:b] & valid
    inter = interviewer_mask[a:b] & valid
    observed = int(valid.sum()) * FRAME_MS
    res_ms, int_ms = int(res.sum()) * FRAME_MS, int(inter.sum()) * FRAME_MS
    silence = int((valid & ~res & ~inter).sum()) * FRAME_MS

    def inside(span: Span) -> bool:
        return start_ms <= span[0] < end_ms

    res_turns = [t for t in turns.respondent if inside(t)]
    int_turns = [t for t in turns.interviewer if inside(t)]
    latencies = sorted(e.latency_ms for e in turns.exchanges if start_ms <= e.answer_start_ms < end_ms)
    total_speech = res_ms + int_ms
    return ConversationStats(
        observed_ms=observed,
        respondent_talk_ms=res_ms,
        interviewer_talk_ms=int_ms,
        silence_ms=silence,
        respondent_share=(res_ms / total_speech) if total_speech else None,
        respondent_turns=len(res_turns),
        interviewer_turns=len(int_turns),
        longest_respondent_turn_ms=max((e - s for s, e in res_turns), default=0),
        longest_interviewer_turn_ms=max((e - s for s, e in int_turns), default=0),
        answer_count=len(latencies),
        answer_latency_median_ms=int(np.percentile(latencies, 50)) if latencies else None,
        answer_latency_p90_ms=int(np.percentile(latencies, 90)) if latencies else None,
        slow_answers=sum(1 for v in latencies if v >= config.slow_answer_ms),
        interviewer_interruptions=sum(1 for s in turns.interviewer_interrupts if inside(s)),
        respondent_interruptions=sum(1 for s in turns.respondent_interrupts if inside(s)),
    )


def _speaker_at(res: np.ndarray, inter: np.ndarray, index: int, speaking_at: float) -> str | None:
    r, i = float(np.nan_to_num(res[index])), float(np.nan_to_num(inter[index]))
    if max(r, i) < speaking_at:
        return None
    return "respondent" if r >= i else "interviewer"


def interviewer_waits(quiet: np.ndarray, res: np.ndarray, inter: np.ndarray, speaking_at: float) -> np.ndarray:
    """Тишина, в которой респондент уже закончил ответ, а следующим заговорил ведущий.

    Это ожидание вопроса или пауза самого ведущего, а не заминка респондента; от тишины, где респондент замолчал
    посреди мысли и продолжил сам, или где ведущий задал вопрос и ответа нет, она отличается именно порядком реплик.
    """
    waiting = np.zeros(len(quiet), dtype=bool)
    for start, end in bool_runs(quiet):
        before = next((s for k in range(start - 1, -1, -1) if (s := _speaker_at(res, inter, k, speaking_at))), None)
        after = next((s for k in range(end, len(quiet)) if (s := _speaker_at(res, inter, k, speaking_at))), None)
        if before == "respondent" and after == "interviewer":
            waiting[start:end] = True
    return waiting
