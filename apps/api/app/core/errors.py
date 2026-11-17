"""Ошибки API: application/problem+json (RFC 9457) со стабильным английским `code`."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

PROBLEM = "application/problem+json"


class AppError(Exception):
    status = 400
    code = "error"
    title = "Error"

    def __init__(self, detail: str | None = None, *, code: str | None = None, extra: dict | None = None):
        super().__init__(detail or self.title)
        self.detail = detail or self.title
        if code:
            self.code = code
        self.extra = extra or {}


class UnauthorizedError(AppError):
    status, code, title = 401, "unauthorized", "Authentication required"


class ForbiddenError(AppError):
    status, code, title = 403, "forbidden", "Not allowed"


class NotFoundError(AppError):
    """Чужое и несуществующее неразличимы."""

    status, code, title = 404, "not_found", "Not found"


class ConflictError(AppError):
    status, code, title = 409, "conflict", "Conflict"


class GoneError(AppError):
    status, code, title = 410, "gone", "Gone"


class ValidationFailed(AppError):
    status, code, title = 422, "validation_error", "Validation failed"


class TooManyAttempts(AppError):
    status, code, title = 429, "too_many_attempts", "Too many attempts"


class StorageUnavailableError(AppError):
    status, code, title = 503, "storage_unavailable", "Object storage is unavailable"


def problem(status: int, code: str, title: str, detail: str, extra: dict | None = None) -> JSONResponse:
    body = {"type": f"urn:ux:error:{code}", "title": title, "status": status, "code": code, "detail": detail}
    body.update(extra or {})
    return JSONResponse(body, status_code=status, media_type=PROBLEM)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        return problem(exc.status, exc.code, exc.title, exc.detail, exc.extra)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        errors = [{"path": ".".join(str(p) for p in e["loc"]), "message": e["msg"]} for e in exc.errors()]
        return problem(422, "validation_error", "Validation failed", "Request validation failed", {"errors": errors})

    @app.exception_handler(StarletteHTTPException)
    async def _http(_: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = {401: "unauthorized", 403: "forbidden", 404: "not_found", 405: "method_not_allowed"}.get(
            exc.status_code, "http_error"
        )
        return problem(exc.status_code, code, str(exc.detail), str(exc.detail))
