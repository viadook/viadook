from enum import StrEnum


class Role(StrEnum):
    ADMIN = "admin"
    RESEARCHER = "researcher"


class InterviewStatus(StrEnum):
    PLANNED = "planned"
    WAITING = "waiting"
    RUNNING = "running"
    PAUSED = "paused"
    FINISHED = "finished"


ACTIVE_STATUSES = (InterviewStatus.WAITING, InterviewStatus.RUNNING, InterviewStatus.PAUSED)  # «идёт» (BR-10)


class Source(StrEnum):
    CAMERA = "camera"
    MICROPHONE = "microphone"
    SCREEN = "screen"


class Device(StrEnum):
    COMPUTER = "computer"
    PHONE = "phone"


class SourceState(StrEnum):
    ABSENT = "absent"  # ещё не публиковался
    LIVE = "live"
    LOST = "lost"  # был live, пропал


class LossReason(StrEnum):
    USER_STOPPED = "user_stopped"
    MUTED = "muted"
    DEVICE_ERROR = "device_error"
    DISCONNECTED = "disconnected"
    LEFT = "left"
    PERMISSION_REVOKED = "permission_revoked"
    UNKNOWN = "unknown"


class EventType(StrEnum):
    INTERVIEW_OPENED = "interview_opened"
    INTERVIEW_STARTED = "interview_started"
    INTERVIEW_FINISHED = "interview_finished"
    RESPONDENT_JOINED = "respondent_joined"
    RESPONDENT_LEFT = "respondent_left"
    RESPONDENT_DROPPED = "respondent_dropped"
    INTERVIEWER_JOINED = "interviewer_joined"
    INTERVIEWER_LEFT = "interviewer_left"
    SOURCE_LIVE = "source_live"
    SOURCE_LOST = "source_lost"
    MEDIA_STATE_CHANGED = "media_state_changed"
    INTERVIEW_PAUSED = "interview_paused"
    INTERVIEW_RESUMED = "interview_resumed"
    RECORDING_STARTED = "recording_started"
    RECORDING_STOPPED = "recording_stopped"
    SYNC_BEEP = "sync_beep"
    MARK_CREATED = "mark_created"
    MARK_UPDATED = "mark_updated"


class Actor(StrEnum):
    SYSTEM = "system"
    INTERVIEWER = "interviewer"
    RESPONDENT = "respondent"
    MEDIA = "media"


class MarkKind(StrEnum):
    POINT = "point"
    INTERVAL = "interval"


class SegmentStatus(StrEnum):
    RECORDING = "recording"
    COMPLETED = "completed"
    FAILED = "failed"


class TrackKind(StrEnum):
    VIDEO = "video"
    AUDIO = "audio"


class LocalRecordingStatus(StrEnum):
    UPLOADING = "uploading"  # куски ещё приходят
    READY = "ready"  # все куски на месте, файл собран
    INCOMPLETE = "incomplete"  # связь с устройством потеряна: собран только непрерывный начальный участок
    FAILED = "failed"


class SyncMethod(StrEnum):
    SERVER_CLOCK = "server_clock"  # время старта файла задачи записи на сервере
    CLIENT_CLOCK = "client_clock"  # старт записи на устройстве по оценке сдвига часов устройства
    AUDIO_XCORR = "audio_xcorr"  # точное совмещение по общему звуку (взаимная корреляция)


class RecordingOrigin(StrEnum):
    SERVER_EGRESS = "server_egress"
    CLIENT_LOCAL = "client_local"


class AnalysisStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
