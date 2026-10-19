from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI

from app.core.errors import install_error_handlers
from app.routers import (
    auth,
    clients,
    health,
    interviews,
    projects,
    respondent,
    results,
    room,
    webhooks,
    workspace,
)

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Фоновая сверка состояний интервью (ADR 0008) подключается здесь
    from app.workers.reconciler import start_reconciler, stop_reconciler

    task = start_reconciler()
    try:
        yield
    finally:
        await stop_reconciler(task)


def create_app() -> FastAPI:
    app = FastAPI(title="UX Interviews API", version="0.1.0", lifespan=lifespan)
    install_error_handlers(app)
    api = APIRouter(prefix=API_PREFIX)
    for module in (
        auth,
        workspace,
        clients,
        projects,
        interviews,
        room,
        respondent,
        results,
        webhooks,
        health,
    ):
        api.include_router(module.router)
    app.include_router(api)
    return app


app = create_app()
