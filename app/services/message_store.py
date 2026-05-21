from __future__ import annotations

import json
from collections import defaultdict
from pathlib import Path
from threading import Lock


class MessageStore:
    def __init__(self, path: Path, max_messages_per_room: int = 500) -> None:
        self.path = path
        self.max_messages_per_room = max_messages_per_room
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = Lock()
        self._messages: dict[str, list[dict]] = defaultdict(list)
        self._load()

    def list_room_messages(self, room: str) -> list[dict]:
        with self._lock:
            return list(self._messages.get(room, []))

    def add(self, room: str, payload: dict) -> None:
        with self._lock:
            messages = self._messages[room]
            messages.append(payload)
            if len(messages) > self.max_messages_per_room:
                del messages[: len(messages) - self.max_messages_per_room]
            self._save_locked()

    def rename_room(self, old_room: str, new_room: str) -> None:
        with self._lock:
            if old_room in self._messages:
                self._messages[new_room] = self._messages.pop(old_room)
                for payload in self._messages[new_room]:
                    payload["room"] = new_room
                self._save_locked()

    def delete_room(self, room: str) -> None:
        with self._lock:
            if room in self._messages:
                del self._messages[room]
                self._save_locked()

    def clear_room(self, room: str) -> None:
        with self._lock:
            self._messages[room] = []
            self._save_locked()

    def remove_attachment(self, room: str, file_id: str) -> None:
        with self._lock:
            messages = self._messages.get(room, [])
            kept_messages = [
                message
                for message in messages
                if message.get("attachment", {}).get("id") != file_id
            ]
            if len(kept_messages) != len(messages):
                self._messages[room] = kept_messages
                self._save_locked()

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return

        if not isinstance(data, dict):
            return

        for room, messages in data.items():
            if isinstance(room, str) and isinstance(messages, list):
                self._messages[room] = [message for message in messages if isinstance(message, dict)]

    def _save_locked(self) -> None:
        data = {room: messages for room, messages in self._messages.items()}
        tmp_path = self.path.with_suffix(".tmp")
        tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp_path.replace(self.path)
