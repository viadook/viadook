from fastapi import APIRouter
from sqlalchemy import text

from app.core.clock import utcnow
from app.deps import DbSession
from app.schemas.recordings import ClockOut

router = APIRouter(tags=["health"])


@router.get("/health")
async def health(db: DbSession) -> dict[str, str]:
    await db.execute(text("select 1"))
    return {"status": "ok"}


@router.get("/clock", response_model=ClockOut, tags=["clock"])
async def clock() -> ClockOut:
    """Серверное время для оценки сдвига часов устройства (алгоритм Кристиана, см. RECORDING_AND_SYNC.md §4)."""
    return ClockOut(server_time_ms=utcnow().timestamp() * 1000)
