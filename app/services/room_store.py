from __future__ import annotations

import json
import re
from pathlib import Path
from threading import Lock


class RoomError(ValueError):
    """Raised when a room operation is invalid."""


class RoomStore:
    def __init__(self, rooms: list[str], path: Path | None = None) -> None:
        self.path = path
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)

        saved_rooms = self._load_rooms()
        cleaned = [self.clean_name(room) for room in saved_rooms or rooms]
        unique_rooms = []
        for room in cleaned:
            if room and room not in unique_rooms:
                unique_rooms.append(room)

        if not unique_rooms:
            unique_rooms = ["general"]

        self._rooms = unique_rooms
        self._default_room = unique_rooms[0]
        self._lock = Lock()

    @property
    def default_room(self) -> str:
        with self._lock:
            return self._default_room

    def list_rooms(self) -> list[str]:
        with self._lock:
            return list(self._rooms)

    def exists(self, room: str) -> bool:
        room = self.clean_name(room)
        with self._lock:
            return room in self._rooms

    def add(self, name: str) -> str:
        room = self.clean_name(name)
        if not room:
            raise RoomError("Nama room tidak boleh kosong.")

        with self._lock:
            if room in self._rooms:
                raise RoomError("Room dengan nama tersebut sudah ada.")
            self._rooms.append(room)
            self._save_locked()
        return room

    def rename(self, old_name: str, new_name: str) -> tuple[str, str]:
        old_room = self.clean_name(old_name)
        new_room = self.clean_name(new_name)
        if not new_room:
            raise RoomError("Nama room baru tidak boleh kosong.")

        with self._lock:
            if old_room not in self._rooms:
                raise RoomError("Room tidak ditemukan.")
            if new_room in self._rooms and new_room != old_room:
                raise RoomError("Room dengan nama tersebut sudah ada.")

            index = self._rooms.index(old_room)
            self._rooms[index] = new_room
            if self._default_room == old_room:
                self._default_room = new_room
            self._save_locked()

        return old_room, new_room

    def delete(self, name: str) -> tuple[str, str]:
        room = self.clean_name(name)
        with self._lock:
            if room not in self._rooms:
                raise RoomError("Room tidak ditemukan.")
            if len(self._rooms) == 1:
                raise RoomError("Minimal harus ada satu room.")

            self._rooms.remove(room)
            if self._default_room == room:
                self._default_room = self._rooms[0]
            fallback_room = self._default_room
            self._save_locked()

        return room, fallback_room

    def _load_rooms(self) -> list[str] | None:
        if not self.path or not self.path.exists():
            return None
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None

        if isinstance(data, dict):
            rooms = data.get("rooms")
        else:
            rooms = data
        if not isinstance(rooms, list):
            return None
        return [room for room in rooms if isinstance(room, str)]

    def _save_locked(self) -> None:
        if not self.path:
            return
        tmp_path = self.path.with_suffix(".tmp")
        tmp_path.write_text(json.dumps({"rooms": self._rooms}, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp_path.replace(self.path)

    @staticmethod
    def clean_name(name: str) -> str:
        name = re.sub(r"\s+", "-", name.strip().lower())
        name = re.sub(r"[^a-z0-9_-]", "", name)
        name = re.sub(r"-{2,}", "-", name).strip("-_")
        return name[:32]
