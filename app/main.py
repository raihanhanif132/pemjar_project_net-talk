from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel

from app.services.chat_manager import ChatManager
from app.services.file_store import FileStore, FileStoreError
from app.services.message_store import MessageStore
from app.services.room_store import RoomError, RoomStore


BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
UPLOAD_DIR = PROJECT_DIR / "storage" / "uploads"
DATA_DIR = PROJECT_DIR / "storage" / "data"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
DATA_DIR.mkdir(parents=True, exist_ok=True)


def reset_chat_storage_on_start() -> None:
    """Start every server run with empty chat/file history."""
    for path in (DATA_DIR / "messages.json", DATA_DIR / "files.json"):
        path.write_text("{}", encoding="utf-8")

    resolved_upload_dir = UPLOAD_DIR.resolve()
    for item in resolved_upload_dir.iterdir():
        if item.name == ".gitkeep":
            continue
        resolved_item = item.resolve()
        if resolved_upload_dir not in resolved_item.parents:
            continue
        if item.is_dir():
            shutil.rmtree(item)
        else:
            item.unlink(missing_ok=True)


reset_chat_storage_on_start()

app = FastAPI(
    title="NetTalk Mini Discord",
    description="Realtime chat with WebSocket and HTTP file sharing.",
    version="2.0.0",
)
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
templates = Jinja2Templates(directory=BASE_DIR / "templates")

room_store = RoomStore(["general", "kelas-pj", "file-sharing", "video"], path=DATA_DIR / "rooms.json")
message_store = MessageStore(DATA_DIR / "messages.json")
chat_manager = ChatManager(message_store=message_store)
file_store = FileStore(
    upload_dir=UPLOAD_DIR,
    public_base_url="/uploads",
    metadata_path=DATA_DIR / "files.json",
    max_size_mb=50,
)


class RoomCreate(BaseModel):
    name: str


class RoomRename(BaseModel):
    name: str


@app.get("/", response_class=HTMLResponse)
async def index(request: Request) -> HTMLResponse:
    return templates.TemplateResponse("index.html", {"request": request})


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.websocket("/ws/{room}/{username}")
async def websocket_endpoint(websocket: WebSocket, room: str, username: str, client_id: str = "anonymous") -> None:
    clean_room = room_store.clean_name(room)
    if not room_store.exists(clean_room):
        clean_room = room_store.default_room

    clean_username = chat_manager.clean_username(username)
    await chat_manager.connect(websocket, clean_room, clean_username, client_id)
    try:
        while True:
            payload = await websocket.receive_json()
            event_type = str(payload.get("type", "message"))
            if event_type == "message":
                message = str(payload.get("message", "")).strip()
                if not message:
                    continue
                await chat_manager.broadcast_chat_for(websocket, message)
                continue
            if event_type == "stream_start":
                await chat_manager.start_stream(websocket, str(payload.get("mode", "monitor")))
                continue
            if event_type == "stream_stop":
                await chat_manager.stop_stream(websocket)
                continue
            if event_type == "stream_watch":
                await chat_manager.request_stream_watch(websocket)
                continue
            if event_type in {"webrtc_offer", "webrtc_answer", "webrtc_ice"}:
                await chat_manager.forward_webrtc_signal(websocket, payload)
    except WebSocketDisconnect:
        await chat_manager.disconnect(websocket)
    except Exception:
        await chat_manager.disconnect(websocket)


@app.get("/api/rooms")
async def list_rooms() -> dict[str, list[str] | str]:
    return {"rooms": room_store.list_rooms(), "defaultRoom": room_store.default_room}


@app.get("/api/rooms/{room}/messages")
async def list_room_messages(room: str) -> dict[str, list[dict]]:
    clean_room = room_store.clean_name(room)
    if not room_store.exists(clean_room):
        raise HTTPException(status_code=404, detail="Room tidak ditemukan.")
    return {"items": message_store.list_room_messages(clean_room)}


@app.get("/api/messages")
async def list_messages(room: str) -> dict[str, list[dict]]:
    clean_room = room_store.clean_name(room)
    if not room_store.exists(clean_room):
        raise HTTPException(status_code=404, detail="Room tidak ditemukan.")
    return {"items": message_store.list_room_messages(clean_room)}


@app.post("/api/rooms")
async def create_room(payload: RoomCreate) -> dict[str, str]:
    try:
        room = room_store.add(payload.name)
    except RoomError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await broadcast_rooms()
    return {"room": room}


@app.patch("/api/rooms/{room}")
async def rename_room(room: str, payload: RoomRename) -> dict[str, str]:
    try:
        old_room, new_room = room_store.rename(room, payload.name)
    except RoomError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await chat_manager.rename_room(old_room, new_room)
    file_store.rename_room(old_room, new_room)
    await broadcast_rooms()
    return {"oldRoom": old_room, "room": new_room}


@app.delete("/api/rooms/{room}")
async def delete_room(room: str) -> dict[str, str]:
    try:
        deleted_room, fallback_room = room_store.delete(room)
    except RoomError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await chat_manager.close_room(deleted_room, fallback_room)
    file_store.clear_room(deleted_room)
    await broadcast_rooms()
    return {"deletedRoom": deleted_room, "fallbackRoom": fallback_room}


@app.post("/api/rooms/{room}/clear")
async def clear_room_chat(room: str) -> dict[str, str]:
    clean_room = room_store.clean_name(room)
    if not room_store.exists(clean_room):
        raise HTTPException(status_code=404, detail="Room tidak ditemukan.")

    file_store.clear_room(clean_room)
    await chat_manager.clear_room_history(clean_room)
    return {"room": clean_room, "status": "cleared"}


@app.post("/api/files/upload")
async def upload_file(
    room: str = Form(...),
    username: str = Form(...),
    message: str = Form(""),
    file: UploadFile = File(...),
) -> dict:
    clean_room = room_store.clean_name(room)
    if not room_store.exists(clean_room):
        raise HTTPException(status_code=404, detail="Room tidak ditemukan.")

    clean_username = chat_manager.clean_username(username)
    if not chat_manager.is_online(clean_room, clean_username):
        raise HTTPException(status_code=403, detail="User harus online di room ini untuk upload file.")

    clean_message = message.strip()[:1000]
    try:
        attachment = await file_store.save_upload(file, clean_room, clean_username)
    except FileStoreError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    payload = await chat_manager.broadcast_attachment(clean_room, clean_username, clean_message, attachment)
    return {"message": payload, "attachment": attachment}


@app.get("/api/files")
async def list_shared_files(room: str) -> dict[str, list[dict]]:
    clean_room = room_store.clean_name(room)
    return {"items": file_store.list_room_files(clean_room)}


@app.get("/api/files/{file_id}/download")
async def download_file(file_id: str) -> FileResponse:
    file_info = file_store.get(file_id)
    if not file_info:
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")

    return FileResponse(
        file_info["path"],
        media_type=file_info["contentType"],
        filename=file_info["name"],
    )


@app.delete("/api/files/{file_id}")
async def delete_file(file_id: str) -> dict[str, str]:
    file_info = file_store.delete(file_id)
    if not file_info:
        raise HTTPException(status_code=404, detail="File tidak ditemukan.")

    room = file_info["room"]
    message_store.remove_attachment(room, file_id)
    await chat_manager.broadcast_file_deleted(room, file_id)
    return {"fileId": file_id, "room": room, "status": "deleted"}


async def broadcast_rooms() -> None:
    await chat_manager.broadcast_all(
        {
            "type": "rooms",
            "rooms": room_store.list_rooms(),
            "defaultRoom": room_store.default_room,
        }
    )
