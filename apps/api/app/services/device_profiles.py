"""Каталог профилей устройств (ADR 0007). Тексты каталога отдаются в API как данные."""

from dataclasses import dataclass

from app.models.enums import Device, Source


@dataclass(frozen=True)
class DeviceSources:
    device: Device
    sources: tuple[Source, ...]


@dataclass(frozen=True)
class DeviceProfile:
    key: str
    title: str
    available: bool
    devices: tuple[DeviceSources, ...]


CATALOG: tuple[DeviceProfile, ...] = (
    DeviceProfile(
        key="computer",
        title="Компьютер",
        available=True,
        devices=(DeviceSources(Device.COMPUTER, (Source.CAMERA, Source.MICROPHONE, Source.SCREEN)),),
    ),
    DeviceProfile(
        key="computer_phone_camera",
        title="Компьютер + телефон (камера)",
        available=False,
        devices=(
            DeviceSources(Device.COMPUTER, (Source.MICROPHONE, Source.SCREEN)),
            DeviceSources(Device.PHONE, (Source.CAMERA,)),
        ),
    ),
    DeviceProfile(
        key="mobile_app",
        title="Мобильное приложение",
        available=False,
        devices=(
            DeviceSources(Device.PHONE, (Source.SCREEN, Source.MICROPHONE)),
            DeviceSources(Device.COMPUTER, (Source.CAMERA, Source.MICROPHONE)),
        ),
    ),
)

_BY_KEY = {p.key: p for p in CATALOG}


def get_profile(key: str) -> DeviceProfile | None:
    return _BY_KEY.get(key)


def snapshot(profile: DeviceProfile) -> dict:
    """Снимок для `interviews.required_sources` (DOMAIN_MODEL.md)."""
    return {
        "profile": profile.key,
        "devices": [{"device": d.device.value, "sources": [s.value for s in d.sources]} for d in profile.devices],
    }
