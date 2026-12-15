"""Лицо респондента по видео камеры: найдено ли лицо, поза головы, взгляд и 52 коэффициента мимики (blendshapes).

Модель — MediaPipe Face Landmarker (код Apache-2.0). Это не распознавание эмоций: коэффициенты описывают положение
частей лица (брови опущены, рот открыт), а что за ними стоит, зависит от человека и ситуации (Barrett и др., 2019).
Кадры берутся 5 раз в секунду. Результат сводится в посекундные ряды.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from viadook_processing.experimental.optional import import_mediapipe
from viadook_processing.experimental.video import iter_frames, probe_size

FPS = 5
TARGET_WIDTH = 640  # OpenFace 2.0 (Baltrusaitis et al., 2018): ширина лица >= 100 px для надёжных AU
EYE_LOOK = ("eyeLookInLeft", "eyeLookOutLeft", "eyeLookInRight", "eyeLookOutRight")
_LEFT_EYE_OUTER = 33
_RIGHT_EYE_OUTER = 263


@dataclass(frozen=True)
class FaceConfig:
    gaze_yaw_deg: float = 20.0  # голова повёрнута от своего обычного положения сильнее — «смотрит в сторону»
    gaze_pitch_deg: float = 20.0  # наклон головы вверх/вниз (телефон, заметки, клавиатура)
    gaze_x: float = 0.4  # то же для взгляда глаз по горизонтали (доля хода зрачка)
    gaze_y: float = 0.45  # то же для взгляда глаз по вертикали
    # Py-Feat (Cheong et al., 2023) и CogMamba (Xie & Guo, 2025): при повороте головы >= 30° точность AU резко падает
    au_max_yaw_deg: float = 30.0
    au_max_pitch_deg: float = 25.0
    # OpenFace 1.0/2.0 (Baltrusaitis et al., 2016/2018): вычитание нижнего перцентиля убирает анатомическое смещение
    calibration_percentile: float = 10.0
    blink_threshold: float = 0.40


@dataclass
class FaceResult:
    presence: np.ndarray  # доля кадров секунды с лицом
    size_ratio: np.ndarray  # высота лица / высота кадра
    yaw: np.ndarray  # градусы
    pitch: np.ndarray
    roll: np.ndarray
    head_motion: np.ndarray  # градусов в секунду
    gaze_off: np.ndarray  # доля кадров секунды, где голова или глаза отведены от обычного положения
    blend: dict[str, np.ndarray] = field(default_factory=dict)  # имя blendshape → среднее за секунду
    gaze_motion: np.ndarray | None = None  # скорость смены направления взгляда (ед/с)
    blink_rate: np.ndarray | None = None  # число морганий в секунду


def head_pose_deg(matrix: np.ndarray) -> tuple[float, float, float]:
    """Поворот лица (рыскание, тангаж, крен) из матрицы 4×4 MediaPipe; масштаб столбцов убирается."""
    rotation = np.asarray(matrix, dtype=np.float64)[:3, :3]
    rotation = rotation / np.maximum(np.linalg.norm(rotation, axis=0), 1e-9)
    yaw = math.degrees(math.atan2(rotation[0, 2], rotation[2, 2]))
    pitch = math.degrees(math.atan2(-rotation[1, 2], math.hypot(rotation[0, 2], rotation[2, 2])))
    roll = math.degrees(math.atan2(rotation[1, 0], rotation[1, 1]))
    return yaw, pitch, roll


def _nan_mean(values: np.ndarray, seconds: int, per: int) -> np.ndarray:
    out = np.full(seconds, np.nan, dtype=np.float32)
    usable = min(seconds, len(values) // per)
    if usable == 0:
        return out
    block = values[: usable * per].reshape(usable, per)
    valid = ~np.isnan(block)
    counts = valid.sum(axis=1)
    sums = np.where(valid, block, 0.0).sum(axis=1)
    with np.errstate(invalid="ignore", divide="ignore"):
        out[:usable] = np.where(counts > 0, sums / np.maximum(counts, 1), np.nan)
    return out


def analyze_face(
    ffmpeg: str,
    path: Path,
    model_path: Path,
    seconds: int,
    config: FaceConfig | None = None,
    progress: Callable[[float], None] | None = None,
) -> FaceResult | None:
    """None, если библиотеки нет, видео не читается или лицо ни разу не найдено."""
    config = config or FaceConfig()
    mediapipe = import_mediapipe()
    size = probe_size(ffmpeg, path)
    if mediapipe is None or size is None or not model_path.is_file():
        return None
    from mediapipe.tasks import python as mp_python  # pyright: ignore[reportMissingImports]
    from mediapipe.tasks.python import vision  # pyright: ignore[reportMissingImports]

    width = min(TARGET_WIDTH, size[0]) // 2 * 2
    height = max(2, round(size[1] * width / size[0]) // 2 * 2)
    options = vision.FaceLandmarkerOptions(
        # Весы отдаём байтами: MediaPipe не открывает файлы по путям с русскими буквами на Windows («Работа в команде»)
        base_options=mp_python.BaseOptions(model_asset_buffer=model_path.read_bytes()),
        running_mode=vision.RunningMode.VIDEO,
        num_faces=1,
        output_face_blendshapes=True,
        output_facial_transformation_matrixes=True,
    )
    frames_total = max(1, seconds * FPS)
    found = np.zeros(frames_total, dtype=bool)
    pose = np.full((frames_total, 3), np.nan, dtype=np.float32)
    face_size = np.full(frames_total, np.nan, dtype=np.float32)
    gaze_x = np.full(frames_total, np.nan, dtype=np.float32)
    gaze_y = np.full(frames_total, np.nan, dtype=np.float32)
    blink_score = np.full(frames_total, np.nan, dtype=np.float32)
    blend: dict[str, np.ndarray] = {}
    with vision.FaceLandmarker.create_from_options(options) as landmarker:
        for index, frame in enumerate(
            iter_frames(ffmpeg, path, fps=FPS, width=width, height=height, pix_fmt="rgb24", channels=3)
        ):
            if index >= frames_total:
                break
            image = mediapipe.Image(image_format=mediapipe.ImageFormat.SRGB, data=np.ascontiguousarray(frame))
            result = landmarker.detect_for_video(image, index * 1000 // FPS)
            if progress is not None and index % 150 == 0:
                progress(min(1.0, index / frames_total))
            if not result.face_blendshapes or not result.face_landmarks:
                continue
            found[index] = True
            scores = {c.category_name: c.score for c in result.face_blendshapes[0] if c.category_name != "_neutral"}
            for name, value in scores.items():
                blend.setdefault(name, np.full(frames_total, np.nan, dtype=np.float32))[index] = value
            if result.facial_transformation_matrixes:
                pose[index] = head_pose_deg(np.asarray(result.facial_transformation_matrixes[0]))
            landmarks = result.face_landmarks[0]
            if len(landmarks) > _RIGHT_EYE_OUTER:
                # Межглазное расстояние (IOD) инвариантно к открыванию рта (jawOpen),
                # в отличие от высоты лица (Grafsgaard et al., 2012)
                lx, ly = landmarks[_LEFT_EYE_OUTER].x, landmarks[_LEFT_EYE_OUTER].y
                rx, ry = landmarks[_RIGHT_EYE_OUTER].x, landmarks[_RIGHT_EYE_OUTER].y
                face_size[index] = math.hypot(rx - lx, ry - ly)
            else:
                ys = [p.y for p in landmarks]
                face_size[index] = max(ys) - min(ys)
            gaze_x[index] = (
                scores.get("eyeLookInLeft", 0.0)
                + scores.get("eyeLookOutRight", 0.0)
                - scores.get("eyeLookOutLeft", 0.0)
                - scores.get("eyeLookInRight", 0.0)
            ) / 2
            gaze_y[index] = (
                scores.get("eyeLookUpLeft", 0.0)
                + scores.get("eyeLookUpRight", 0.0)
                - scores.get("eyeLookDownLeft", 0.0)
                - scores.get("eyeLookDownRight", 0.0)
            ) / 2
            blink_score[index] = (scores.get("eyeBlinkLeft", 0.0) + scores.get("eyeBlinkRight", 0.0)) / 2
    if not found.any():
        return None

    yaw_median = float(np.nanmedian(pose[:, 0])) if not np.isnan(pose[:, 0]).all() else 0.0
    pitch_median = float(np.nanmedian(pose[:, 1])) if not np.isnan(pose[:, 1]).all() else 0.0
    gaze_x_median = float(np.nanmedian(gaze_x)) if not np.isnan(gaze_x).all() else 0.0
    gaze_y_median = float(np.nanmedian(gaze_y)) if not np.isnan(gaze_y).all() else 0.0
    with np.errstate(invalid="ignore"):
        away = (
            (np.abs(pose[:, 0] - yaw_median) > config.gaze_yaw_deg)
            | (np.abs(pose[:, 1] - pitch_median) > config.gaze_pitch_deg)
            | (np.abs(gaze_x - gaze_x_median) > config.gaze_x)
            | (np.abs(gaze_y - gaze_y_median) > config.gaze_y)
        ).astype(np.float32)
        frontal = (
            found
            & (np.abs(pose[:, 0] - yaw_median) <= config.au_max_yaw_deg)
            & (np.abs(pose[:, 1] - pitch_median) <= config.au_max_pitch_deg)
        )
    away[~found] = np.nan

    # Pose-gating + персональная калибровка AU по нижнему перцентилю (OpenFace 2.0; Py-Feat 2023)
    calibrated_blend: dict[str, np.ndarray] = {}
    for name, values in blend.items():
        gated = np.where(frontal, values, np.nan).astype(np.float32)
        if not name.startswith("eyeLook"):
            valid_vals = gated[np.isfinite(gated)]
            if valid_vals.size >= 15:
                floor = float(np.percentile(valid_vals, config.calibration_percentile))
                gated = np.where(np.isfinite(gated), np.maximum(0.0, gated - floor), np.nan).astype(np.float32)
        calibrated_blend[name] = gated

    blink_cal = np.where(frontal, blink_score, np.nan).astype(np.float32)
    blink_valid = blink_cal[np.isfinite(blink_cal)]
    if blink_valid.size >= 15:
        blink_floor = float(np.percentile(blink_valid, config.calibration_percentile))
        blink_cal = np.where(np.isfinite(blink_cal), np.maximum(0.0, blink_cal - blink_floor), np.nan).astype(
            np.float32
        )

    motion = np.full(frames_total, np.nan, dtype=np.float32)
    delta = np.linalg.norm(np.diff(pose, axis=0), axis=1) * FPS  # градусов в секунду между соседними кадрами
    motion[1:] = np.where(found[1:] & found[:-1], delta, np.nan)

    # Goldberg & Kotval (1999): исключаем кадры морганий перед расчётом подвижности взгляда
    blink_high = frontal & (np.nan_to_num(blink_cal, nan=0.0) >= config.blink_threshold)
    gaze_ok = found & ~blink_high
    gaze_x_clean = np.where(gaze_ok, gaze_x, np.nan)
    gaze_y_clean = np.where(gaze_ok, gaze_y, np.nan)
    gaze_vec = np.stack([gaze_x_clean, gaze_y_clean], axis=1)
    gaze_delta = np.linalg.norm(np.diff(gaze_vec, axis=0), axis=1) * FPS
    gaze_mot = np.full(frames_total, np.nan, dtype=np.float32)
    gaze_mot[1:] = np.where(gaze_ok[1:] & gaze_ok[:-1], gaze_delta, np.nan)

    blink_edge = np.zeros(frames_total, dtype=np.float32)
    blink_edge[0] = float(blink_high[0])
    blink_edge[1:] = (blink_high[1:] & ~blink_high[:-1]).astype(np.float32)
    blink_per_s = np.full(seconds, np.nan, dtype=np.float32)
    usable_s = min(seconds, frames_total // FPS)
    if usable_s > 0:
        seen_s = frontal[: usable_s * FPS].reshape(usable_s, FPS).any(axis=1)
        blink_per_s[:usable_s] = np.where(
            seen_s, blink_edge[: usable_s * FPS].reshape(usable_s, FPS).sum(axis=1), np.nan
        )

    return FaceResult(
        presence=_nan_mean(found.astype(np.float32), seconds, FPS),
        size_ratio=_nan_mean(face_size, seconds, FPS),
        yaw=_nan_mean(pose[:, 0], seconds, FPS),
        pitch=_nan_mean(pose[:, 1], seconds, FPS),
        roll=_nan_mean(pose[:, 2], seconds, FPS),
        head_motion=_nan_mean(motion, seconds, FPS),
        gaze_off=_nan_mean(away, seconds, FPS),
        blend={name: _nan_mean(values, seconds, FPS) for name, values in calibrated_blend.items()},
        gaze_motion=_nan_mean(gaze_mot, seconds, FPS),
        blink_rate=blink_per_s,
    )
