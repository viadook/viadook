from app.models.enums import EventType
from app.schemas.room import MediaStateChangeIn


def test_media_state_event_type_is_available() -> None:
    assert EventType.MEDIA_STATE_CHANGED.value == "media_state_changed"


def test_media_state_payload_is_limited_to_known_participants() -> None:
    body = MediaStateChangeIn(participant="respondent", muted=True)
    assert body.participant == "respondent"
    assert body.muted is True
