from fastapi import APIRouter, Request, Response

from app.core.errors import UnauthorizedError
from app.deps import DbSession
from app.media import Media
from app.services.webhooks import handle_media_event
from app.storage import Storage

router = APIRouter(tags=["webhooks"])


@router.post("/webhooks/livekit", status_code=204)
async def livekit_webhook(request: Request, db: DbSession, media: Media, storage: Storage):
    """Подпись проверяет медиасервер-обёртка (JWT в заголовке Authorization). Cookie и CSRF здесь не нужны."""
    body = await request.body()
    try:
        event = media.parse_webhook(body, request.headers.get("authorization"))
    except ValueError as exc:
        raise UnauthorizedError("Invalid webhook signature", code="webhook_signature") from exc
    await handle_media_event(db, media, storage, event)
    return Response(status_code=204)
