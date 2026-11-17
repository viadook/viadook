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
TARGET_WIDTH = 480
EYE_LOOK = ("eyeLookInLeft", "eyeLookOutLeft", "eyeLookInRight", "eyeLookOutRight")


@dataclass(frozen=True)
class FaceConfig:
    gaze_yaw_deg: float = 20.0  # голова повёрнута от своего обычного положения сильнее — «смотрит в сторону»
    gaze_x: float = 0.4  # то же для взгляда глаз (доля хода зрачка)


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
            ys = [p.y for p in result.face_landmarks[0]]
            face_size[index] = max(ys) - min(ys)
            gaze_x[index] = (
                scores.get("eyeLookInLeft", 0.0)
                + scores.get("eyeLookOutRight", 0.0)
                - scores.get("eyeLookOutLeft", 0.0)
                - scores.get("eyeLookInRight", 0.0)
            ) / 2
    if not found.any():
        return None

    yaw_median = float(np.nanmedian(pose[:, 0])) if not np.isnan(pose[:, 0]).all() else 0.0
    gaze_median = float(np.nanmedian(gaze_x)) if not np.isnan(gaze_x).all() else 0.0
    with np.errstate(invalid="ignore"):
        away = (
            (np.abs(pose[:, 0] - yaw_median) > config.gaze_yaw_deg) | (np.abs(gaze_x - gaze_median) > config.gaze_x)
        ).astype(np.float32)
    away[~found] = np.nan
    motion = np.full(frames_total, np.nan, dtype=np.float32)
    delta = np.linalg.norm(np.diff(pose, axis=0), axis=1) * FPS  # градусов в секунду между соседними кадрами
    motion[1:] = np.where(found[1:] & found[:-1], delta, np.nan)

    return FaceResult(
        presence=_nan_mean(found.astype(np.float32), seconds, FPS),
        size_ratio=_nan_mean(face_size, seconds, FPS),
        yaw=_nan_mean(pose[:, 0], seconds, FPS),
        pitch=_nan_mean(pose[:, 1], seconds, FPS),
        roll=_nan_mean(pose[:, 2], seconds, FPS),
        head_motion=_nan_mean(motion, seconds, FPS),
        gaze_off=_nan_mean(away, seconds, FPS),
        blend={name: _nan_mean(values, seconds, FPS) for name, values in blend.items()},
    )
