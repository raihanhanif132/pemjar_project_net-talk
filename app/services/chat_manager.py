from __future__ import annotations

import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from fastapi import WebSocket

from app.services.message_store import MessageStore


JAKARTA_TZ = timezone(timedelta(hours=7), name="Asia/Jakarta")


class ChatManager:
    def __init__(self, message_store: MessageStore) -> None:
        self._rooms: dict[str, dict[WebSocket, str]] = defaultdict(dict)
        self._socket_rooms: dict[WebSocket, str] = {}
        self._socket_users: dict[WebSocket, str] = {}
        self._socket_clients: dict[WebSocket, str] = {}
        self._user_clients: dict[str, tuple[str, WebSocket]] = {}
        self._streams: dict[str, dict[str, str]] = {}
        self._message_store = message_store

    async def connect(self, websocket: WebSocket, room: str, username: str, client_id: str) -> None:
        await websocket.accept()

        username_key = username.lower()
        current = self._user_clients.get(username_key)
        if current and current[0] != client_id:
            await self._send_to(
                websocket,
                {
                    "type": "error",
                    "code": "USERNAME_TAKEN",
                    "message": f"Nama {username} sedang digunakan. Pilih nama lain.",
                    "timestamp": self._timestamp(),
                },
            )
            await websocket.close(code=1008)
            return

        if current and current[1] is not websocket:
            await self.disconnect(current[1], announce=False)

        self._rooms[room][websocket] = username
        self._socket_rooms[websocket] = room
        self._socket_users[websocket] = username
        self._socket_clients[websocket] = client_id
        self._user_clients[username_key] = (client_id, websocket)

        await self._send_to(
            websocket,
            {
                "type": "connected",
                "room": room,
                "username": username,
                "timestamp": self._timestamp(),
            },
        )
        await self._send_to(
            websocket,
            {
                "type": "history",
                "room": room,
                "messages": self._message_store.list_room_messages(room),
                "timestamp": self._timestamp(),
            },
        )
        await self._send_stream_state(websocket, room)
        await self.broadcast_system(room, f"{username} joined.")
        await self.broadcast_users(room)

    async def disconnect(self, websocket: WebSocket, announce: bool = True) -> None:
        room = self._socket_rooms.pop(websocket, None)
        username = self._socket_users.pop(websocket, None)
        client_id = self._socket_clients.pop(websocket, None)
        if not room:
            return

        if username and client_id:
            username_key = username.lower()
            current = self._user_clients.get(username_key)
            if current == (client_id, websocket):
                self._user_clients.pop(username_key, None)

        if websocket in self._rooms.get(room, {}):
            del self._rooms[room][websocket]

        current_stream = self._streams.get(room)
        if (
            current_stream
            and username
            and client_id
            and current_stream["username"].lower() == username.lower()
            and current_stream["clientId"] == client_id
        ):
            self._streams.pop(room, None)
            await self.broadcast(
                room,
                {
                    "type": "stream_stopped",
                    "room": room,
                    "username": username,
                    "reason": "disconnect",
                    "timestamp": self._timestamp(),
                },
            )

        if not self._rooms.get(room):
            self._rooms.pop(room, None)
            return

        if username and announce:
            await self.broadcast_system(room, f"{username} left.")
        await self.broadcast_users(room)

    async def broadcast_chat_for(self, websocket: WebSocket, message: str) -> dict | None:
        room = self._socket_rooms.get(websocket)
        username = self._socket_users.get(websocket)
        if not room or not username:
            return None
        return await self.broadcast_chat(room, username, message)

    async def broadcast_chat(self, room: str, username: str, message: str) -> dict:
        payload = self._event("message", message[:1000], room=room, username=username)
        self._remember(room, payload)
        await self.broadcast(room, payload)
        return payload

    async def broadcast_attachment(
        self,
        room: str,
        username: str,
        message: str,
        attachment: dict,
    ) -> dict:
        payload = self._event(
            "attachment",
            message[:1000],
            room=room,
            username=username,
            attachment=attachment,
        )
        self._remember(room, payload)
        await self.broadcast(room, payload)
        return payload

    async def broadcast_system(self, room: str, message: str) -> None:
        await self.broadcast(room, self._event("system", message, room=room))

    async def broadcast_users(self, room: str) -> None:
        users = sorted(set(self._rooms.get(room, {}).values()), key=str.lower)
        await self.broadcast(
            room,
            {
                "type": "users",
                "room": room,
                "users": users,
                "timestamp": self._timestamp(),
            },
        )

    async def broadcast(self, room: str, payload: dict) -> None:
        stale: list[WebSocket] = []
        for websocket in list(self._rooms.get(room, {})):
            try:
                await self._send_to(websocket, payload)
            except Exception:
                stale.append(websocket)

        for websocket in stale:
            await self.disconnect(websocket)

    async def broadcast_all(self, payload: dict) -> None:
        sent: set[WebSocket] = set()
        for sockets in list(self._rooms.values()):
            for websocket in list(sockets):
                if websocket in sent:
                    continue
                try:
                    await self._send_to(websocket, payload)
                    sent.add(websocket)
                except Exception:
                    await self.disconnect(websocket)

    async def start_stream(self, websocket: WebSocket, mode: str) -> None:
        room = self._socket_rooms.get(websocket)
        username = self._socket_users.get(websocket)
        client_id = self._socket_clients.get(websocket)
        if not room or not username or not client_id:
            return

        clean_mode = mode if mode in {"monitor", "window", "browser"} else "monitor"
        current_stream = self._streams.get(room)
        if current_stream and (
            current_stream["username"].lower() != username.lower()
            or current_stream["clientId"] != client_id
        ):
            await self._send_to(
                websocket,
                {
                    "type": "stream_error",
                    "code": "STREAM_BUSY",
                    "room": room,
                    "username": current_stream["username"],
                    "mode": current_stream["mode"],
                    "message": f"Room ini sedang live oleh {current_stream['username']}.",
                    "timestamp": self._timestamp(),
                },
            )
            return

        stream = {
            "username": username,
            "clientId": client_id,
            "mode": clean_mode,
        }
        self._streams[room] = stream
        await self.broadcast(
            room,
            {
                "type": "stream_started",
                "room": room,
                "username": username,
                "mode": clean_mode,
                "timestamp": self._timestamp(),
            },
        )

    async def stop_stream(self, websocket: WebSocket) -> None:
        room = self._socket_rooms.get(websocket)
        username = self._socket_users.get(websocket)
        client_id = self._socket_clients.get(websocket)
        if not room or not username or not client_id:
            return

        current_stream = self._streams.get(room)
        if not current_stream:
            return
        if (
            current_stream["username"].lower() != username.lower()
            or current_stream["clientId"] != client_id
        ):
            await self._send_to(
                websocket,
                {
                    "type": "stream_error",
                    "code": "STREAM_NOT_OWNER",
                    "room": room,
                    "message": "Hanya user yang sedang live yang bisa menghentikan live stream.",
                    "timestamp": self._timestamp(),
                },
            )
            return

        self._streams.pop(room, None)
        await self.broadcast(
            room,
            {
                "type": "stream_stopped",
                "room": room,
                "username": username,
                "reason": "stopped",
                "timestamp": self._timestamp(),
            },
        )

    async def request_stream_watch(self, websocket: WebSocket) -> None:
        room = self._socket_rooms.get(websocket)
        viewer = self._socket_users.get(websocket)
        viewer_client_id = self._socket_clients.get(websocket)
        if not room or not viewer or not viewer_client_id:
            return

        current_stream = self._streams.get(room)
        if not current_stream:
            await self._send_to(
                websocket,
                {
                    "type": "stream_error",
                    "code": "NO_STREAM",
                    "room": room,
                    "message": "Belum ada live stream aktif di room ini.",
                    "timestamp": self._timestamp(),
                },
            )
            return

        if current_stream["username"].lower() == viewer.lower():
            await self._send_to(
                websocket,
                {
                    "type": "stream_error",
                    "code": "WATCH_OWN_STREAM",
                    "room": room,
                    "message": "Kamu sedang menjadi broadcaster di room ini.",
                    "timestamp": self._timestamp(),
                },
            )
            return

        streamer_socket = self._get_user_socket(current_stream["username"])
        if not streamer_socket or self._socket_rooms.get(streamer_socket) != room:
            self._streams.pop(room, None)
            await self.broadcast(
                room,
                {
                    "type": "stream_stopped",
                    "room": room,
                    "username": current_stream["username"],
                    "reason": "missing_streamer",
                    "timestamp": self._timestamp(),
                },
            )
            return

        await self._send_to(
            websocket,
            {
                "type": "stream_waiting",
                "room": room,
                "username": current_stream["username"],
                "timestamp": self._timestamp(),
            },
        )
        await self._send_to(
            streamer_socket,
            {
                "type": "stream_watch",
                "room": room,
                "viewer": viewer,
                "viewerClientId": viewer_client_id,
                "timestamp": self._timestamp(),
            },
        )

    async def forward_webrtc_signal(self, websocket: WebSocket, payload: dict) -> None:
        room = self._socket_rooms.get(websocket)
        sender = self._socket_users.get(websocket)
        sender_client_id = self._socket_clients.get(websocket)
        target = self.clean_username(str(payload.get("target", "")))
        signal_type = str(payload.get("type", ""))
        if signal_type not in {"webrtc_offer", "webrtc_answer", "webrtc_ice"}:
            return
        if not room or not sender or not sender_client_id or not target:
            return

        target_socket = self._get_user_socket(target)
        if not target_socket or self._socket_rooms.get(target_socket) != room:
            await self._send_to(
                websocket,
                {
                    "type": "stream_error",
                    "code": "TARGET_OFFLINE",
                    "room": room,
                    "message": f"User {target} tidak online di room ini.",
                    "timestamp": self._timestamp(),
                },
            )
            return

        forwarded = {
            "type": signal_type,
            "room": room,
            "from": sender,
            "fromClientId": sender_client_id,
            "timestamp": self._timestamp(),
        }
        if signal_type in {"webrtc_offer", "webrtc_answer"}:
            forwarded["description"] = payload.get("description")
        if signal_type == "webrtc_ice":
            forwarded["candidate"] = payload.get("candidate")
        await self._send_to(target_socket, forwarded)

    async def rename_room(self, old_room: str, new_room: str) -> None:
        self._message_store.rename_room(old_room, new_room)
        if old_room in self._streams:
            self._streams[new_room] = self._streams.pop(old_room)

        if old_room == new_room or old_room not in self._rooms:
            return

        moved_sockets = self._rooms.pop(old_room)
        self._rooms[new_room].update(moved_sockets)
        for websocket in moved_sockets:
            self._socket_rooms[websocket] = new_room
            await self._send_to(
                websocket,
                {
                    "type": "room_renamed",
                    "oldRoom": old_room,
                    "room": new_room,
                    "timestamp": self._timestamp(),
                },
            )

        await self.broadcast_system(new_room, f"Room #{old_room} changed to #{new_room}.")
        await self.broadcast_users(new_room)

    async def close_room(self, room: str, fallback_room: str) -> None:
        self._message_store.delete_room(room)
        self._streams.pop(room, None)
        sockets = list(self._rooms.get(room, {}))
        for websocket in sockets:
            try:
                await self._send_to(
                    websocket,
                    {
                        "type": "room_deleted",
                        "room": room,
                        "fallbackRoom": fallback_room,
                        "timestamp": self._timestamp(),
                    },
                )
                await websocket.close(code=1000)
            except Exception:
                pass
            username = self._socket_users.pop(websocket, None)
            client_id = self._socket_clients.pop(websocket, None)
            if username and client_id:
                username_key = username.lower()
                current = self._user_clients.get(username_key)
                if current == (client_id, websocket):
                    self._user_clients.pop(username_key, None)
            self._socket_rooms.pop(websocket, None)
        self._rooms.pop(room, None)

    async def clear_room_history(self, room: str) -> None:
        self._message_store.clear_room(room)
        await self.broadcast(
            room,
            {
                "type": "history_cleared",
                "room": room,
                "timestamp": self._timestamp(),
            },
        )

    async def broadcast_file_deleted(self, room: str, file_id: str) -> None:
        await self.broadcast(
            room,
            {
                "type": "file_deleted",
                "room": room,
                "fileId": file_id,
                "timestamp": self._timestamp(),
            },
        )

    def is_online(self, room: str, username: str) -> bool:
        username_key = username.lower()
        current = self._user_clients.get(username_key)
        if not current:
            return False
        websocket = current[1]
        return self._socket_rooms.get(websocket) == room

    async def _send_stream_state(self, websocket: WebSocket, room: str) -> None:
        current_stream = self._streams.get(room)
        await self._send_to(
            websocket,
            {
                "type": "stream_state",
                "room": room,
                "active": bool(current_stream),
                "username": current_stream["username"] if current_stream else "",
                "mode": current_stream["mode"] if current_stream else "",
                "timestamp": self._timestamp(),
            },
        )

    def _get_user_socket(self, username: str) -> WebSocket | None:
        current = self._user_clients.get(username.lower())
        if not current:
            return None
        return current[1]

    def _remember(self, room: str, payload: dict) -> None:
        self._message_store.add(room, payload)

    @staticmethod
    async def _send_to(websocket: WebSocket, payload: dict) -> None:
        await websocket.send_json(payload)

    @classmethod
    def clean_username(cls, username: str) -> str:
        username = re.sub(r"\s+", " ", username).strip()
        username = re.sub(r"[^a-zA-Z0-9_. -]", "", username)
        return username[:24] or "Guest"

    @classmethod
    def _event(cls, event_type: str, message: str, **extra: object) -> dict:
        return {
            "type": event_type,
            "message": message,
            "timestamp": cls._timestamp(),
            **extra,
        }

    @staticmethod
    def _timestamp() -> str:
        return datetime.now(tz=JAKARTA_TZ).isoformat(timespec="seconds")
