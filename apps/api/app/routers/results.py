"""Результаты: список файлов, скачивание с Range, manifest.json, marks.csv."""

import uuid
from urllib.parse import quote

from fastapi import APIRouter, Query, Response

from app.core.errors import NotFoundError
from app.deps import CurrentPrincipal, DbSession
from app.schemas.results import ResultsOut
from app.services import results
from app.storage import Storage

router = APIRouter(tags=["results"])


def _attachment(name: str) -> dict[str, str]:
    return {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"}


@router.get("/interviews/{interview_id}/results", response_model=ResultsOut)
async def get_results(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return results.build_results(await results.load(db, principal, interview_id))


@router.get("/interviews/{interview_id}/files/{file_id}")
async def get_file(
    interview_id: uuid.UUID,
    file_id: uuid.UUID,
    principal: CurrentPrincipal,
    db: DbSession,
    storage: Storage,
    download: bool = Query(False, description="true — скачать, иначе открыть в плеере"),
):
    data = await results.load(db, principal, interview_id)
    seg = next((s for s in data.segments if s.id == file_id), None)
    if seg is None or not seg.storage_key or await storage.stat(seg.storage_key) is None:
        raise NotFoundError("File not found", code="file_not_found")
    return storage.serve(
        seg.storage_key, filename=results.file_name(seg), media_type=seg.mime_type, inline=not download
    )


@router.get("/interviews/{interview_id}/manifest.json")
async def get_manifest(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    data = await results.load(db, principal, interview_id)
    return Response(results.manifest_json(data), media_type="application/json", headers=_attachment("manifest.json"))


@router.get("/interviews/{interview_id}/marks.csv")
async def get_marks_csv(interview_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    data = await results.load(db, principal, interview_id)
    return Response(results.marks_csv(data), media_type="text/csv; charset=utf-8", headers=_attachment("marks.csv"))
