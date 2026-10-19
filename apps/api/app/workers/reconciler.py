"""Фоновая сверка состояния интервью с медиасервером (ADR 0008). Реализация — services/interview_state."""

import asyncio


def start_reconciler() -> asyncio.Task | None:
    return None


async def stop_reconciler(task: asyncio.Task | None) -> None:
    if task:
        task.cancel()
