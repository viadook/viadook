from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse

from app.core.config import Settings
from app.core.errors import problem
from app.deps import AppSettings, CurrentPrincipal, DbSession
from app.schemas.auth import (
    AcceptInviteRequest,
    ChangePasswordRequest,
    InviteInfo,
    LoginRequest,
    MeOut,
    UserOut,
    WorkspaceOut,
)
from app.services import auth as auth_service

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        settings.session_cookie_name,
        token,
        max_age=settings.session_ttl_days * 86400,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def _me(result: auth_service.LoginResult) -> MeOut:
    return MeOut(
        user=UserOut.model_validate(result.user),
        workspace=WorkspaceOut.model_validate(result.workspace),
        role=result.role,
        csrf_token=result.session.csrf_token,
        must_change_password=result.user.must_change_password,
    )


@router.post("/login", response_model=MeOut, responses={401: {"description": "invalid_credentials"}})
async def login(body: LoginRequest, request: Request, response: Response, db: DbSession, settings: AppSettings):
    ip = request.client.host if request.client else "unknown"
    result = await auth_service.login(
        db,
        settings,
        email=body.email,
        password=body.password,
        ip=ip,
        user_agent=request.headers.get("user-agent"),
    )
    if result is None:
        return problem(401, "invalid_credentials", "Invalid credentials", "Wrong email or password")
    me = _me(result)
    json = JSONResponse(me.model_dump(mode="json"))
    _set_cookie(json, settings, result.token)
    return json


@router.post("/logout", status_code=204)
async def logout(principal: CurrentPrincipal, response: Response, db: DbSession, settings: AppSettings):
    await auth_service.logout(db, principal)
    response.delete_cookie(settings.session_cookie_name, path="/")
    response.status_code = 204
    return response


@router.post("/change-password", status_code=204)
async def change_password(body: ChangePasswordRequest, principal: CurrentPrincipal, db: DbSession):
    await auth_service.change_password(db, principal, current=body.current_password, new=body.new_password)
    return Response(status_code=204)


@router.get("/me", response_model=MeOut)
async def me(principal: CurrentPrincipal, db: DbSession):
    workspace = await auth_service.get_workspace(db, principal)
    return MeOut(
        user=UserOut(id=principal.user_id, email=principal.email, display_name=principal.display_name),
        workspace=WorkspaceOut.model_validate(workspace),
        role=principal.role,
        csrf_token=principal.csrf_token,
        must_change_password=principal.must_change_password,
    )


@router.get("/invites/{token}", response_model=InviteInfo)
async def invite_info(token: str, db: DbSession):
    workspace, invite = await auth_service.describe_invite(db, token)
    return InviteInfo(workspace_name=workspace.name, role=invite.role)


@router.post("/accept-invite", response_model=MeOut)
async def accept_invite(body: AcceptInviteRequest, request: Request, db: DbSession, settings: AppSettings):
    result = await auth_service.accept_invite(
        db,
        settings,
        token=body.token,
        email=body.email,
        password=body.password,
        display_name=body.display_name,
        user_agent=request.headers.get("user-agent"),
    )
    json = JSONResponse(_me(result).model_dump(mode="json"))
    _set_cookie(json, settings, result.token)
    return json
