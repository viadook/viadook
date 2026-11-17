"""LISTEN/NOTIFY: соединение живёт вне коротких транзакций запросов."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import asyncpg

from app.core.config import get_settings


@asynccontextmanager
async def listen(channel: str, *, payload_filter: str | None = None) -> AsyncIterator[asyncio.Queue[str | None]]:
    queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=1)

    def push(value: str | None) -> None:
        if value is not None and payload_filter is not None and value != payload_filter:
            return
        # Уведомление — сигнал перечитать проекцию/очередь, несколько подряд можно объединить.
        if queue.full():
            queue.get_nowait()
        queue.put_nowait(value)

    connection = await asyncpg.connect(get_settings().database_url.replace("postgresql+asyncpg://", "postgresql://"))
    connection.add_termination_listener(lambda _: push(None))
    await connection.add_listener(channel, lambda _connection, _pid, _channel, payload: push(payload))
    try:
        yield queue
    finally:
        await connection.close()
