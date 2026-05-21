from __future__ import annotations

import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Lock
from uuid import uuid4

from fastapi import UploadFile


JAKARTA_TZ = timezone(timedelta(hours=7), name="Asia/Jakarta")

ALLOWED_EXTENSIONS = {
    ".avi",
    ".csv",
    ".doc",
    ".docx",
    ".gif",
    ".jpeg",
    ".jpg",
    ".m4a",
    ".mkv",
    ".mov",
    ".mp3",
    ".mp4",
    ".ogg",
    ".pdf",
    ".png",
    ".ppt",
    ".pptx",
    ".rar",
    ".txt",
    ".wav",
    ".webm",
    ".webp",
    ".xls",
    ".xlsx",
    ".zip",
}


class FileStoreError(ValueError):
    """Raised when an uploaded file cannot be accepted."""


class FileStore:
    def __init__(
        self,
        upload_dir: Path,
        public_base_url: str,
        metadata_path: Path,
        max_size_mb: int = 50,
    ) -> None:
        self.upload_dir = upload_dir
        self.public_base_url = public_base_url.rstrip("/")
        self.metadata_path = metadata_path
        self.max_size = max_size_mb * 1024 * 1024
        self._files: dict[str, dict] = {}
        self._lock = Lock()
        self.metadata_path.parent.mkdir(parents=True, exist_ok=True)
        self._load()

    async def save_upload(self, upload: UploadFile, room: str, username: str) -> dict:
        original_name = safe_original_name(upload.filename or "")
        extension = Path(original_name).suffix.lower()
        if not original_name or not extension:
            raise FileStoreError("File harus memiliki nama dan ekstensi.")
        if extension not in ALLOWED_EXTENSIONS:
            raise FileStoreError(f"Ekstensi {extension} belum diizinkan.")

        today = datetime.now(tz=JAKARTA_TZ).strftime("%Y%m%d")
        room_dir = self.upload_dir / room / today
        room_dir.mkdir(parents=True, exist_ok=True)

        file_id = uuid4().hex
        stored_name = f"{file_id}{extension}"
        target_path = room_dir / stored_name

        size = 0
        with target_path.open("wb") as handle:
            while chunk := await upload.read(1024 * 1024):
                size += len(chunk)
                if size > self.max_size:
                    handle.close()
                    target_path.unlink(missing_ok=True)
                    raise FileStoreError("Ukuran file melebihi batas 50 MB.")
                handle.write(chunk)

        relative_url = f"{room}/{today}/{stored_name}"
        content_type = upload.content_type or "application/octet-stream"
        file_info = {
            "id": file_id,
            "room": room,
            "username": username,
            "name": original_name,
            "storedName": stored_name,
            "size": size,
            "sizeLabel": format_size(size),
            "contentType": content_type,
            "kind": detect_kind(content_type, extension),
            "url": f"{self.public_base_url}/{relative_url}",
            "downloadUrl": f"/api/files/{file_id}/download",
            "uploadedAt": datetime.now(tz=JAKARTA_TZ).isoformat(timespec="seconds"),
            "path": str(target_path),
        }
        with self._lock:
            self._files[file_id] = file_info
            self._save_locked()
        return public_file_info(file_info)

    def list_room_files(self, room: str, limit: int = 30) -> list[dict]:
        with self._lock:
            items = [
                public_file_info(file_info)
                for file_info in self._files.values()
                if file_info["room"] == room
            ]
        items.sort(key=lambda item: item["uploadedAt"], reverse=True)
        return items[:limit]

    def get(self, file_id: str) -> dict | None:
        with self._lock:
            return self._files.get(file_id)

    def delete(self, file_id: str) -> dict | None:
        with self._lock:
            file_info = self._files.pop(file_id, None)
            if not file_info:
                return None
            self._save_locked()

        path = Path(file_info["path"])
        try:
            if path.exists() and path.is_file():
                path.unlink()
        except OSError:
            pass

        return public_file_info(file_info)

    def rename_room(self, old_room: str, new_room: str) -> None:
        with self._lock:
            changed = False
            for file_info in self._files.values():
                if file_info["room"] == old_room:
                    file_info["room"] = new_room
                    changed = True
            if changed:
                self._save_locked()

    def clear_room(self, room: str) -> None:
        with self._lock:
            changed = False
            for file_id, file_info in list(self._files.items()):
                if file_info["room"] == room:
                    del self._files[file_id]
                    changed = True
            if changed:
                self._save_locked()

    def _load(self) -> None:
        if not self.metadata_path.exists():
            return
        try:
            data = json.loads(self.metadata_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return

        if not isinstance(data, dict):
            return

        for file_id, file_info in data.items():
            if not isinstance(file_id, str) or not isinstance(file_info, dict):
                continue
            path = file_info.get("path")
            if path and Path(path).exists():
                self._files[file_id] = file_info

    def _save_locked(self) -> None:
        tmp_path = self.metadata_path.with_suffix(".tmp")
        tmp_path.write_text(json.dumps(self._files, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp_path.replace(self.metadata_path)


def safe_original_name(filename: str) -> str:
    filename = Path(filename).name.strip()
    filename = re.sub(r"\s+", " ", filename)
    filename = re.sub(r'[<>:"/\\|?*]', "_", filename)
    return filename[:160]


def detect_kind(content_type: str, extension: str) -> str:
    if content_type.startswith("image/") or extension in {".gif", ".jpeg", ".jpg", ".png", ".webp"}:
        return "image"
    if content_type.startswith("audio/") or extension in {".m4a", ".mp3", ".ogg", ".wav"}:
        return "audio"
    if content_type.startswith("video/") or extension in {".avi", ".mkv", ".mov", ".mp4", ".webm"}:
        return "video"
    return "file"


def format_size(size: int) -> str:
    units = ["B", "KB", "MB", "GB"]
    value = float(size)
    for unit in units:
        if value < 1024 or unit == units[-1]:
            if unit == "B":
                return f"{int(value)} {unit}"
            return f"{value:.1f} {unit}"
        value /= 1024
    return f"{size} B"


def public_file_info(file_info: dict) -> dict:
    return {
        key: value
        for key, value in file_info.items()
        if key != "path"
    }
