import uuid

from fastapi import APIRouter, Response

from app.deps import AppSettings, CurrentPrincipal, DbSession
from app.schemas.workspace import (
    InviteCreate,
    InviteCreated,
    InviteOut,
    MemberCreate,
    MemberCreated,
    MemberOut,
    MemberPatch,
    TemporaryPassword,
)
from app.services import workspace as service

router = APIRouter(prefix="/workspace", tags=["workspace"])


@router.get("/members", response_model=list[MemberOut])
async def list_members(principal: CurrentPrincipal, db: DbSession):
    return await service.list_members(db, principal)


@router.post("/members", response_model=MemberCreated, status_code=201)
async def create_member(body: MemberCreate, principal: CurrentPrincipal, db: DbSession):
    return await service.create_member(db, principal, body)


@router.post("/members/{user_id}/reset-password", response_model=TemporaryPassword)
async def reset_password(user_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    return await service.reset_password(db, principal, user_id)


@router.patch("/members/{user_id}", response_model=MemberOut)
async def change_role(user_id: uuid.UUID, body: MemberPatch, principal: CurrentPrincipal, db: DbSession):
    return await service.change_role(db, principal, user_id, body.role)


@router.delete("/members/{user_id}", status_code=204)
async def remove_member(user_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    await service.remove_member(db, principal, user_id)
    return Response(status_code=204)


@router.get("/invites", response_model=list[InviteOut])
async def list_invites(principal: CurrentPrincipal, db: DbSession):
    return await service.list_invites(db, principal)


@router.post("/invites", response_model=InviteCreated, status_code=201)
async def create_invite(body: InviteCreate, principal: CurrentPrincipal, db: DbSession, settings: AppSettings):
    return await service.create_invite(db, settings, principal, body.role)


@router.delete("/invites/{invite_id}", status_code=204)
async def revoke_invite(invite_id: uuid.UUID, principal: CurrentPrincipal, db: DbSession):
    await service.revoke_invite(db, principal, invite_id)
    return Response(status_code=204)
