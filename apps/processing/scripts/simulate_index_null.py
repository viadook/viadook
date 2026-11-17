"""Калибровка индекса затруднений этапа и моментов для просмотра на синтетических интервью.

Нулевая модель: затруднений нет — шум сигналов (нормальный, с тяжёлыми хвостами, AR(1)), естественные паузы и тихое
чтение задания, обычный ход разговора, часть дорожек может отсутствовать. Модель с эпизодами: в один этап вставлен
эпизод затруднения (вопрос → молчание при неподвижном экране → поздний ответ, напряжённый голос, брови, фразы
затруднения, слова-паразиты, возвраты на экраны) заданной силы и длины. Сборка — настоящая `build_report`.

Запуск из apps/api: uv run python scripts/simulate_index_null.py [--quick]
"""

import argparse
import dataclasses
import sys
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # запуск из apps/api без установки пакета

from viadook_contracts.analysis_report import InsightReport, TranscriptHit, TranscriptSegment

from viadook_processing.experimental.audio import FRAME_MS
from viadook_processing.experimental.face import FaceResult
from viadook_processing.experimental.insights import Inputs, InsightConfig, StageSpan, build_report

SEED = 20261021
PER_S = 1000 // FRAME_MS
NOISES = ("normal", "heavy", "ar1")
DURATIONS_MIN = (15, 30, 60)
EPISODE_S = (20, 45, 90)
STRENGTHS: dict[str, dict[str, float]] = {
    "weak": {"stall_s": 6, "f0": 1.0, "rms": 2.0, "brow": 0.04, "phrases": 0, "fillers": 1.0, "revisits": 0},
    "medium": {"stall_s": 10, "f0": 2.0, "rms": 4.0, "brow": 0.08, "phrases": 1, "fillers": 2.0, "revisits": 1},
    "strong": {"stall_s": 16, "f0": 3.0, "rms": 6.0, "brow": 0.12, "phrases": 2, "fillers": 3.0, "revisits": 2},
}
PHRASE_RATE_PER_MIN = 0.04  # фоновые срабатывания словаря затруднений в обычной речи
FILLER_RATE_PER_S = 0.05  # ≈ 3 слова-паразита в минуту речи
NOW = datetime(2026, 10, 21, tzinfo=UTC)
CATCH_PAD_S = 5
CONFIG = InsightConfig()  # подменяется флагами --trust / --moment-trust / --raised / --high


@dataclass
class Seg:
    who: str
    a: float
    b: float
    hits: int = 0  # вставленные фразы затруднения
    filler_rate: float = FILLER_RATE_PER_S


@dataclass
class Episode:
    stage_id: str
    start_s: float
    end_s: float
    strength: str
    length_s: int


@dataclass
class Sim:
    noise: str
    minutes: int
    report: InsightReport
    episode: Episode | None


def noise(rng: np.random.Generator, kind: str, n: int, sd: float) -> np.ndarray:
    if kind == "normal":
        x = rng.normal(0.0, 1.0, n)
    elif kind == "heavy":
        x = rng.standard_t(3, n) / np.sqrt(3.0)  # t(3), приведённое к единичной дисперсии
    else:
        phi = 0.9
        e = rng.normal(0.0, np.sqrt(1 - phi**2), n)
        x = np.empty(n)
        x[0] = rng.normal()
        for i in range(1, n):
            x[i] = phi * x[i - 1] + e[i]
    return sd * x


def conversation(rng: np.random.Generator, seconds: int) -> tuple[list[Seg], list[tuple[float, float]]]:
    """Вопрос → ответ с короткими паузами; иногда «думает» внутри ответа и тихо читает задание между вопросами."""
    segs: list[Seg] = []
    silences: list[tuple[float, float]] = []
    t = float(rng.uniform(0.0, 2.0))
    while t < seconds:
        q = float(rng.uniform(2.0, 10.0))
        segs.append(Seg("interviewer", t, t + q))
        t += q + float(rng.lognormal(np.log(0.9), 0.6))
        end = t + float(rng.uniform(5.0, 45.0))
        while t < end:
            chunk = max(0.5, min(float(rng.uniform(1.5, 8.0)), end - t))
            segs.append(Seg("respondent", t, t + chunk))
            t += chunk
            gap = float(rng.uniform(0.2, 0.9)) if rng.random() < 0.85 else float(rng.uniform(1.5, 6.0))
            if gap >= 1.5:
                silences.append((t, t + gap))
            t += gap
        gap = float(rng.uniform(0.3, 2.5))
        if rng.random() < 0.08:
            gap += float(rng.uniform(3.0, 12.0))
            silences.append((t, t + gap))
        t += gap
    return segs, silences


def masks(segs: list[Seg], seconds: int, pauses: list[tuple[int, int]]) -> tuple[np.ndarray, np.ndarray]:
    frames = seconds * PER_S
    out = {"respondent": np.zeros(frames, dtype=bool), "interviewer": np.zeros(frames, dtype=bool)}
    for s in segs:
        out[s.who][int(s.a * PER_S) : int(s.b * PER_S)] = True
    for a, b in pauses:
        for m in out.values():
            m[a // FRAME_MS : b // FRAME_MS] = False
    return out["respondent"], out["interviewer"]


def screen_series(rng: np.random.Generator, seconds: int, idle_spans: list[tuple[float, float]]) -> np.ndarray:
    """Экран: чередование «стоит» и «меняется» (марковская цепь), в отрезках idle_spans — стоит."""
    act = np.empty(seconds)
    idle = rng.random() < 0.5
    i = 0
    while i < seconds:
        run = max(1, int(rng.exponential(6.0 if idle else 4.0)))
        n = len(act[i : i + run])
        act[i : i + run] = 0.001 if idle else rng.lognormal(np.log(0.02), 0.8, n)
        i += run
        idle = not idle
    for a, b in idle_spans:
        act[int(a) : int(np.ceil(b))] = 0.001
    return act


def face_series(rng: np.random.Generator, kind: str, seconds: int, brow_add: np.ndarray) -> FaceResult:
    zeros = np.zeros(seconds)
    brow = np.clip(0.12 + noise(rng, kind, seconds, 0.03) + brow_add, 0, 1)
    smile = np.clip(0.08 + np.abs(noise(rng, kind, seconds, 0.05)), 0, 1)
    return FaceResult(
        presence=np.where(rng.random(seconds) < 0.03, 0.2, 1.0),
        size_ratio=np.full(seconds, 0.3),
        yaw=zeros,
        pitch=zeros,
        roll=zeros,
        head_motion=np.abs(noise(rng, kind, seconds, 4.0)) + 1.0,
        gaze_off=np.clip(0.1 + noise(rng, kind, seconds, 0.08), 0, 1),
        blend={"browDownLeft": brow, "browDownRight": brow, "mouthSmileLeft": smile, "mouthSmileRight": smile},
    )


def transcript(rng: np.random.Generator, segs: list[Seg]) -> list[TranscriptSegment]:
    out: list[TranscriptSegment] = []
    for s in segs:
        hits: list[TranscriptHit] = []
        fillers = 0
        if s.who == "respondent":
            dur = s.b - s.a
            fillers = int(rng.poisson(s.filler_rate * dur))
            count = int(rng.poisson(PHRASE_RATE_PER_MIN * dur / 60)) + s.hits
            hits = [
                TranscriptHit(kind="confusion", phrase="не понимаю", offset_ms=int(rng.uniform(s.a, s.b) * 1000))
                for _ in range(count)
            ]
        out.append(
            TranscriptSegment(
                track_id=s.who,
                speaker=s.who,  # pyright: ignore[reportArgumentType]
                offset_ms=int(s.a * 1000),
                end_offset_ms=int(s.b * 1000),
                text="…",
                confidence=0.9,
                hits=hits,
                fillers=fillers,
            )
        )
    return out


def stages(rng: np.random.Generator, seconds: int) -> list[StageSpan]:
    k = int(rng.integers(3, 9))
    lengths = 45 + rng.dirichlet(np.full(k, 2.0)) * (seconds - 45 * k)
    edges = np.concatenate([[0], np.cumsum(lengths)]).astype(int)
    edges[-1] = seconds
    return [StageSpan(f"s{i}", [f"s{i}"], int(edges[i]) * 1000, int(edges[i + 1]) * 1000) for i in range(k)]


def inject(
    rng: np.random.Generator, segs: list[Seg], spans: list[StageSpan], level: str, length: int
) -> tuple[list[Seg], list[tuple[float, float]], Episode]:
    """Эпизод: вопрос, молчание при стоящем экране, ответ с фразами и паразитами; при длине ≥ 45 с — второе молчание."""
    p = STRENGTHS[level]
    eligible = [s for s in spans if (s.end_ms - s.start_ms) / 1000 >= length + 20] or [
        max(spans, key=lambda s: s.end_ms - s.start_ms)
    ]
    stage = eligible[int(rng.integers(len(eligible)))]
    lo, hi = stage.start_ms / 1000 + 5, max(stage.start_ms / 1000 + 5, stage.end_ms / 1000 - length - 5)
    t0 = float(rng.uniform(lo, hi))
    t1 = t0 + length
    kept = [s for s in segs if s.b <= t0 or s.a >= t1]
    stall = float(p["stall_s"])
    new = [Seg("interviewer", t0, t0 + 3)]
    stalls = [(t0 + 3, t0 + 3 + stall)]
    t = t0 + 3 + stall
    second = length >= 45
    phrases = int(p["phrases"])
    while t < t1 - 0.5:
        chunk = min(float(rng.uniform(2.0, 6.0)), t1 - t)
        hit = 1 if phrases > 0 else 0
        phrases -= hit
        new.append(Seg("respondent", t, t + chunk, hits=hit, filler_rate=FILLER_RATE_PER_S * (1 + p["fillers"])))
        t += chunk + 0.5
        if second and t > (t0 + t1) / 2 and t + stall * 0.7 < t1:
            stalls.append((t, t + stall * 0.7))
            t += stall * 0.7
            second = False
    episode = Episode(stage.stage_id, t0, t1, level, length)
    return sorted(kept + new, key=lambda s: s.a), stalls, episode


def simulate(rng: np.random.Generator, kind: str, minutes: int, level: str | None, length: int) -> Sim:
    seconds = minutes * 60
    spans = stages(rng, seconds)
    segs, silences = conversation(rng, seconds)
    reading = [s for s in silences if rng.random() < 0.5]  # тихое чтение: экран стоит
    episode: Episode | None = None
    stalls: list[tuple[float, float]] = []
    if level is not None:
        segs, stalls, episode = inject(rng, segs, spans, level, length)
    pauses: list[tuple[int, int]] = []
    if rng.random() < 0.3:
        start = float(rng.uniform(60, seconds - 240))
        end = start + float(rng.uniform(60, 180))
        if episode is None or end < episode.start_s or start > episode.end_s:
            pauses.append((int(start * 1000), int(end * 1000)))
    res, inter = masks(segs, seconds, pauses)
    f0 = 8.0 + noise(rng, kind, seconds, 1.2)
    rms = -28.0 + noise(rng, kind, seconds, 3.0)
    brow_add = np.zeros(seconds)
    revisits = list(rng.uniform(0, seconds, rng.poisson(0.4 * minutes)) * 1000)
    if episode is not None:
        p = STRENGTHS[episode.strength]
        a, b = int(episode.start_s), int(np.ceil(episode.end_s))
        f0[a:b] += p["f0"]
        rms[a:b] += p["rms"]
        brow_add[a:b] += p["brow"]
        revisits += list(rng.uniform(episode.start_s, episode.end_s, int(p["revisits"])) * 1000)
    has_face, has_screen = rng.random() > 0.25, rng.random() > 0.2
    has_text, has_voice = rng.random() > 0.15, rng.random() > 0.1
    inp = Inputs(
        interview_id="sim",
        duration_ms=seconds * 1000,
        language="ru",
        stages=spans,
        pauses=pauses,
        marks=[],
        respondent_mask=res,
        interviewer_mask=inter,
        res_f0_st=f0 if has_voice else None,
        res_rms_db=rms if has_voice else None,
        screen_activity=screen_series(rng, seconds, reading + stalls) if has_screen else None,
        screen_revisits_ms=sorted(int(x) for x in revisits) if has_screen else [],
        screen_bursts_ms=sorted(int(x) for x in rng.uniform(0, seconds, rng.poisson(minutes)) * 1000)
        if has_screen
        else [],
        face=face_series(rng, kind, seconds, brow_add) if has_face else None,
        transcript=transcript(rng, segs) if has_text else [],
        transcript_used=has_text,
        now=NOW,
    )
    return Sim(kind, minutes, build_report(inp, CONFIG), episode)


def pct(values: list[float], q: float) -> float:
    return float(np.percentile(values, q)) if values else float("nan")


def share(values: list[float], threshold: float) -> float:
    return 100.0 * sum(v >= threshold for v in values) / len(values) if values else float("nan")


def indices(sim: Sim) -> list[float]:
    return [st.index for st in sim.report.stages if st.index is not None]


def difficulty_moments(sim: Sim, min_score: float = 0.0) -> list:
    return [m for m in sim.report.moments if m.polarity == "difficulty" and m.score >= min_score]


def null_tables(sims: list[Sim]) -> tuple[float, float]:
    all_idx = [v for s in sims for v in indices(s)]
    print(f"\n== Нулевая модель: {len(sims)} интервью, {len(all_idx)} этапов с индексом ==")
    qs = (50, 75, 85, 90, 95, 99)
    print(
        "перцентили индекса этапа: "
        + ", ".join(f"p{q}={pct(all_idx, q):.1f}" for q in qs)
        + f", max={max(all_idx):.1f}"
    )
    print(f"доля этапов ≥15 (повышенный+): {share(all_idx, 15):.1f} %, ≥30 (высокий): {share(all_idx, 30):.1f} %")
    any15 = 100 * np.mean([any(v >= 15 for v in indices(s)) for s in sims])
    any30 = 100 * np.mean([any(v >= 30 for v in indices(s)) for s in sims])
    print(f"интервью хотя бы с одним этапом ≥15: {any15:.1f} %, ≥30: {any30:.1f} %")
    print("\nсрез            этапов   p50   p85   p95  ≥15,%  ≥30,%  мом/10мин  notable+/10мин  strong/10мин")
    groups: list[tuple[str, list[Sim]]] = [("все", sims)]
    groups += [(f"шум {k}", [s for s in sims if s.noise == k]) for k in NOISES]
    groups += [(f"{m} мин", [s for s in sims if s.minutes == m]) for m in DURATIONS_MIN]
    for name, group in groups:
        idx = [v for s in group for v in indices(s)]
        tenmin = sum(s.minutes for s in group) / 10
        m_all = sum(len(difficulty_moments(s)) for s in group) / tenmin
        m_not = sum(len(difficulty_moments(s, 0.45)) for s in group) / tenmin
        m_str = sum(len(difficulty_moments(s, 0.7)) for s in group) / tenmin
        print(
            f"{name:14s} {len(idx):6d} {pct(idx, 50):5.1f} {pct(idx, 85):5.1f} {pct(idx, 95):5.1f}"
            f" {share(idx, 15):6.1f} {share(idx, 30):6.1f} {m_all:10.2f} {m_not:15.2f} {m_str:13.2f}"
        )
    kinds: dict[str, int] = {}
    for s in sims:
        for m in difficulty_moments(s):
            for sig in m.signals:
                kinds[sig.kind] = kinds.get(sig.kind, 0) + 1
    print("признаки в ложных моментах: " + ", ".join(f"{k}={v}" for k, v in sorted(kinds.items(), key=lambda x: -x[1])))
    raised, high = pct(all_idx, 85), pct(all_idx, 95)
    print(f"доля этапов ≥20: {share(all_idx, 20):.1f} %, ≥25: {share(all_idx, 25):.1f} %")
    print(f"\nпредложение: повышенный от p85 = {raised:.1f}, высокий от p95 = {high:.1f}")
    return raised, high


def caught(sim: Sim, min_score: float) -> bool:
    ep = sim.episode
    assert ep is not None
    lo, hi = (ep.start_s - CATCH_PAD_S) * 1000, (ep.end_s + CATCH_PAD_S) * 1000
    return any(m.offset_ms < hi and m.end_offset_ms > lo for m in difficulty_moments(sim, min_score))


def power_tables(sims: list[Sim], raised: float, high: float) -> None:
    print(f"\n== Модель с эпизодом: {len(sims)} интервью (один эпизод в одном этапе) ==")
    print(
        f"срез            n  медиана эп.  медиана др.  ≥15,%  ≥30,%  ≥{raised:.1f},%  ≥{high:.1f},%"
        "  момент±5с,%  notable+,%  ранг1,%"
    )
    groups: list[tuple[str, list[Sim]]] = []
    groups += [(f"сила {k}", [s for s in sims if s.episode and s.episode.strength == k]) for k in STRENGTHS]
    groups += [(f"длина {n} с", [s for s in sims if s.episode and s.episode.length_s == n]) for n in EPISODE_S]
    extra: list[str] = []
    for name, group in groups:
        ep_idx, other, rank1, n = [], [], 0, 0
        for s in group:
            assert s.episode is not None
            row = {st.stage_id: st.index for st in s.report.stages}
            mine = row.get(s.episode.stage_id)
            if mine is None:
                continue
            n += 1
            ep_idx.append(mine)
            rest = [v for k, v in row.items() if k != s.episode.stage_id and v is not None]
            other += rest
            rank1 += all(mine >= v for v in rest)
        extra.append(f"{name}: ≥20 {share(ep_idx, 20):.1f} %, ≥25 {share(ep_idx, 25):.1f} %")
        hit = 100 * np.mean([caught(s, 0.0) for s in group]) if group else float("nan")
        hit_n = 100 * np.mean([caught(s, 0.45) for s in group]) if group else float("nan")
        print(
            f"{name:12s} {n:4d} {pct(ep_idx, 50):12.1f} {pct(other, 50):12.1f} {share(ep_idx, 15):6.1f}"
            f" {share(ep_idx, 30):6.1f} {share(ep_idx, raised):8.1f} {share(ep_idx, high):8.1f}"
            f" {hit:12.1f} {hit_n:11.1f} {100 * rank1 / max(n, 1):8.1f}"
        )
    print()
    print(*extra, sep="\n")


def _pairs(text: str | None, base: tuple[tuple[str, float], ...]) -> tuple[tuple[str, float], ...]:
    values = dict(base)
    for item in (text or "").split(","):
        if item.strip():
            key, value = item.split("=")
            if key.strip() not in values:
                raise SystemExit(f"неизвестный ключ {key.strip()!r}")
            values[key.strip()] = float(value)
    return tuple(values.items())


def _configure(args: argparse.Namespace) -> InsightConfig:
    base = InsightConfig()
    moments = dataclasses.replace(base.moments, trust=_pairs(args.moment_trust, base.moments.trust))
    return dataclasses.replace(
        base,
        trust=_pairs(args.trust, base.trust),
        moments=moments,
        raised_index=args.raised if args.raised is not None else base.raised_index,
        high_index=args.high if args.high is not None else base.high_index,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quick", action="store_true", help="мало повторов: проверка, что скрипт работает")
    parser.add_argument("--trust", help="доверие составляющих индекса, например voice=0.35,face=0.3")
    parser.add_argument("--moment-trust", help="доверие видов наблюдений в моментах, например voice_tension=0.4")
    parser.add_argument("--raised", type=float, help="порог «повышенного» уровня")
    parser.add_argument("--high", type=float, help="порог «высокого» уровня")
    args = parser.parse_args()
    global CONFIG
    CONFIG = _configure(args)
    n_null, n_alt = (18, 9) if args.quick else (900, 270)
    rng = np.random.default_rng(SEED)
    started = time.perf_counter()
    null = [simulate(rng, NOISES[i % 3], DURATIONS_MIN[(i // 3) % 3], None, 0) for i in range(n_null)]
    raised, high = null_tables(null)
    alt = [
        simulate(rng, NOISES[i % 3], DURATIONS_MIN[(i // 3) % 3], level, EPISODE_S[(i // 9) % 3])
        for level in STRENGTHS
        for i in range(n_alt)
    ]
    power_tables(alt, raised, high)
    print(f"\nвремя: {time.perf_counter() - started:.0f} с, seed={SEED}")


if __name__ == "__main__":
    main()
