from types import SimpleNamespace
from typing import cast

import pytest

from app.core.errors import StorageUnavailableError
from app.services import results
from app.storage.local import LocalStorage


def test_failed_remote_export_removes_the_partial_archive(tmp_path, monkeypatch):
    create = results.tempfile.NamedTemporaryFile
    monkeypatch.setattr(results.tempfile, "NamedTemporaryFile", lambda **kw: create(dir=tmp_path, **kw))
    storage = LocalStorage(tmp_path / "objects", "/out")

    def failed_open(key):
        raise StorageUnavailableError()

    monkeypatch.setattr(storage, "open", failed_open)
    data = cast(
        results.ResultsData,
        SimpleNamespace(
            segments=[], analysis=SimpleNamespace(files=[{"key": "analysis/report.json", "name": "report.json"}])
        ),
    )
    with pytest.raises(StorageUnavailableError):
        results.build_archive(data, storage)
    assert list(tmp_path.glob("interview-*.zip")) == []
