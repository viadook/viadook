from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute

from app.core.errors import install_error_handlers
from app.routers import (
    analysis,
    auth,
    clients,
    health,
    interviews,
    projects,
    recordings,
    respondent,
    results,
    room,
    webhooks,
    workspace,
)

API_PREFIX = "/api/v1"


def operation_id(route: APIRoute) -> str:
    """Короткие понятные имена операций для сгенерированного TypeScript-клиента: `<тег>_<функция>`."""
    return f"{route.tags[0]}_{route.name}" if route.tags else route.name


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Фоновая сверка состояний интервью и обработка записей с устройств подключаются здесь
    from app.workers.postprocess import start_postprocess, stop_postprocess
    from app.workers.processing_bridge import start_processing_bridge, stop_processing_bridge
    from app.workers.reconciler import start_reconciler, stop_reconciler

    task = start_reconciler()
    post = start_postprocess()
    bridge = start_processing_bridge()
    try:
        yield
    finally:
        await stop_processing_bridge(bridge)
        await stop_reconciler(task)
        await stop_postprocess(post)


def create_app() -> FastAPI:
    app = FastAPI(
        title="UX Interviews API", version="0.1.0", lifespan=lifespan, generate_unique_id_function=operation_id
    )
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
        recordings,
        results,
        analysis,
        webhooks,
        health,
    ):
        api.include_router(module.router)
    app.include_router(api)
    return app


app = create_app()
