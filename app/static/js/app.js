const RTC_CONFIG = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

const state = {
  rooms: [],
  defaultRoom: "general",
  username: localStorage.getItem("nettalk.username") || "",
  clientId: getClientId(),
  activeRoom: localStorage.getItem("nettalk.room") || "general",
  socket: null,
  reconnectTimer: null,
  connected: false,
  manualDisconnect: false,
  stream: {
    active: false,
    streamer: "",
    mode: "screen",
    localStream: null,
    remoteStream: null,
    isStreaming: false,
    isWatching: false,
    stopInProgress: false,
    peerConnections: new Map(),
    pendingCandidates: new Map(),
  },
  audio: {
    chunks: [],
    mediaRecorder: null,
    stream: null,
    isRecording: false,
    discardNext: false,
    timerInterval: null,
    startedAt: 0,
  },
};

const elements = {
  connectionPill: document.getElementById("connectionPill"),
  connectionText: document.getElementById("connectionText"),
  disconnectButton: document.getElementById("disconnectButton"),
  roomList: document.getElementById("roomList"),
  userList: document.getElementById("userList"),
  onlineCount: document.getElementById("onlineCount"),
  roomInfoName: document.getElementById("roomInfoName"),
  activeRoomTitle: document.getElementById("activeRoomTitle"),
  messageList: document.getElementById("messageList"),
  chatForm: document.getElementById("chatForm"),
  messageInput: document.getElementById("messageInput"),
  fileInput: document.getElementById("fileInput"),
  selectedFile: document.getElementById("selectedFile"),
  addRoomButton: document.getElementById("addRoomButton"),
  changeNameButton: document.getElementById("changeNameButton"),
  clearChatButton: document.getElementById("clearChatButton"),
  nameDialog: document.getElementById("nameDialog"),
  nameForm: document.getElementById("nameForm"),
  nameInput: document.getElementById("nameInput"),
  sharedFileList: document.getElementById("sharedFileList"),
  refreshFilesButton: document.getElementById("refreshFilesButton"),
  plusMenuButton: document.getElementById("plusMenuButton"),
  plusMenu: document.getElementById("plusMenu"),
  uploadFileMenuButton: document.getElementById("uploadFileMenuButton"),
  shareScreenMenuButton: document.getElementById("shareScreenMenuButton"),
  audioMenuButton: document.getElementById("audioMenuButton"),
  audioMenuText: document.getElementById("audioMenuText"),
  streamCallout: document.getElementById("streamCallout"),
  streamCalloutText: document.getElementById("streamCalloutText"),
  watchStreamButton: document.getElementById("watchStreamButton"),
  streamViewer: document.getElementById("streamViewer"),
  streamStatus: document.getElementById("streamStatus"),
  streamStage: document.getElementById("streamStage"),
  streamVideo: document.getElementById("streamVideo"),
  streamEmpty: document.getElementById("streamEmpty"),
  closeStreamViewerButton: document.getElementById("closeStreamViewerButton"),
  stopStreamButton: document.getElementById("stopStreamButton"),
  fullscreenStreamButton: document.getElementById("fullscreenStreamButton"),
  audioOverlay: document.getElementById("audioOverlay"),
  audioTimer: document.getElementById("audioTimer"),
  cancelAudioButton: document.getElementById("cancelAudioButton"),
  sendAudioButton: document.getElementById("sendAudioButton"),
};

async function init() {
  bindEvents();
  renderStreamPanel();
  renderPlusMenuState();
  await loadRooms();
  await Promise.all([loadRoomHistory(), loadSharedFiles()]);

  if (!state.username) {
    openNameDialog();
  } else {
    connectSocket();
  }
}

function bindEvents() {
  elements.chatForm.addEventListener("submit", sendComposer);
  elements.fileInput.addEventListener("change", renderSelectedFile);
  elements.addRoomButton.addEventListener("click", addRoom);
  elements.changeNameButton.addEventListener("click", openNameDialog);
  elements.clearChatButton.addEventListener("click", clearRoomChat);
  elements.refreshFilesButton.addEventListener("click", loadSharedFiles);
  elements.disconnectButton.addEventListener("click", toggleConnection);
  elements.plusMenuButton.addEventListener("click", togglePlusMenu);
  elements.uploadFileMenuButton.addEventListener("click", () => {
    closePlusMenu();
    elements.fileInput.click();
  });
  elements.shareScreenMenuButton.addEventListener("click", () => {
    closePlusMenu();
    if (state.stream.isStreaming) {
      stopScreenShare();
    } else {
      startScreenShare();
    }
  });
  elements.watchStreamButton.addEventListener("click", watchStream);
  elements.audioMenuButton.addEventListener("click", () => {
    closePlusMenu();
    toggleAudioRecording();
  });
  elements.cancelAudioButton.addEventListener("click", discardAudioRecording);
  elements.sendAudioButton.addEventListener("click", stopAudioRecording);
  elements.closeStreamViewerButton.addEventListener("click", hideStreamViewer);
  elements.stopStreamButton.addEventListener("click", () => stopScreenShare());
  elements.fullscreenStreamButton.addEventListener("click", openStreamFullscreen);
  document.addEventListener("click", (event) => {
    if (!elements.plusMenu.hidden && !event.target.closest(".composer-plus")) {
      closePlusMenu();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closePlusMenu();
      if (!state.stream.isStreaming) {
        hideStreamViewer();
      }
    }
  });

  elements.nameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const username = cleanUsername(elements.nameInput.value);
    state.username = username || "Guest";
    state.manualDisconnect = false;
    localStorage.setItem("nettalk.username", state.username);
    elements.nameDialog.close();
    appendSystemMessage(`Masuk sebagai ${state.username}.`);
    connectSocket();
  });
}

async function loadRooms() {
  const response = await fetch("/api/rooms");
  const data = await response.json();
  state.rooms = data.rooms || [];
  state.defaultRoom = data.defaultRoom || state.rooms[0] || "general";
  if (!state.rooms.includes(state.activeRoom)) {
    state.activeRoom = state.defaultRoom;
    localStorage.setItem("nettalk.room", state.activeRoom);
  }
  renderRooms();
  renderActiveRoom();
}

async function addRoom() {
  const room = prompt("Nama room baru:");
  if (!room) {
    return;
  }
  const created = await sendJson("/api/rooms", "POST", { name: room });
  if (!created) {
    return;
  }
  await loadRooms();
  switchRoom(created.room);
}

async function renameRoom(room) {
  const nextName = prompt(`Ubah nama room #${room}:`, room);
  if (!nextName) {
    return;
  }
  const result = await sendJson(`/api/rooms/${encodeURIComponent(room)}`, "PATCH", { name: nextName });
  if (!result) {
    return;
  }
  if (state.activeRoom === result.oldRoom) {
    state.activeRoom = result.room;
    localStorage.setItem("nettalk.room", state.activeRoom);
  }
  await loadRooms();
  await loadSharedFiles();
}

async function deleteRoom(room) {
  if (!confirm(`Hapus room #${room}? User di room ini akan dipindahkan ke room lain.`)) {
    return;
  }
  const result = await sendJson(`/api/rooms/${encodeURIComponent(room)}`, "DELETE");
  if (!result) {
    return;
  }
  if (state.activeRoom === result.deletedRoom) {
    state.activeRoom = result.fallbackRoom;
    localStorage.setItem("nettalk.room", state.activeRoom);
    connectSocket();
  }
  await loadRooms();
  await loadSharedFiles();
}

async function sendJson(url, method, body = null) {
  try {
    const response = await fetch(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Request gagal.");
    }
    return data;
  } catch (error) {
    appendSystemMessage(error.message);
    return null;
  }
}

function connectSocket() {
  if (!state.username) {
    openNameDialog();
    return;
  }

  if (state.socket) {
    state.socket.close();
  }
  clearTimeout(state.reconnectTimer);
  state.manualDisconnect = false;
  setConnectionState("reconnecting", "Connecting");

  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const room = encodeURIComponent(state.activeRoom);
  const username = encodeURIComponent(state.username);
  const clientId = encodeURIComponent(state.clientId);
  const socket = new WebSocket(`${protocol}://${window.location.host}/ws/${room}/${username}?client_id=${clientId}`);
  state.socket = socket;

  socket.addEventListener("open", () => {
    state.connected = true;
    setConnectionState("connected", "Connected");
  });

  socket.addEventListener("message", (event) => {
    const payload = JSON.parse(event.data);
    handleSocketPayload(payload);
  });

  socket.addEventListener("close", () => {
    if (socket !== state.socket) {
      return;
    }
    state.connected = false;
    renderUsers([]);
    handleSocketClosedForStream();
    if (state.manualDisconnect) {
      setConnectionState("disconnected", "Disconnected");
      return;
    }
    setConnectionState("reconnecting", "Reconnecting");
    state.reconnectTimer = setTimeout(connectSocket, 1800);
  });

  socket.addEventListener("error", () => {
    setConnectionState("reconnecting", "Connection Issue");
  });
}

function disconnectSocket() {
  state.manualDisconnect = true;
  clearTimeout(state.reconnectTimer);
  if (state.stream.isStreaming) {
    sendSocket({ type: "stream_stop" }, false);
  }
  resetStreamSession();
  discardAudioRecording();
  if (state.socket) {
    state.socket.close();
  }
  state.socket = null;
  state.connected = false;
  renderUsers([]);
  setConnectionState("disconnected", "Disconnected");
  appendSystemMessage("Koneksi chat diputus dari browser.");
}

function toggleConnection() {
  if (state.connected || state.socket) {
    disconnectSocket();
    return;
  }
  state.manualDisconnect = false;
  connectSocket();
}

function handleSocketPayload(payload) {
  if (payload.type === "error") {
    state.manualDisconnect = true;
    appendSystemMessage(payload.message || "Koneksi ditolak server.");
    setConnectionState("disconnected", "Disconnected");
    if (payload.code === "USERNAME_TAKEN") {
      state.username = "";
      localStorage.removeItem("nettalk.username");
      setTimeout(openNameDialog, 350);
    }
    if (state.socket) {
      state.socket.close();
    }
    return;
  }

  if (payload.type === "connected") {
    if (payload.room && payload.room !== state.activeRoom) {
      state.activeRoom = payload.room;
      localStorage.setItem("nettalk.room", state.activeRoom);
      renderActiveRoom();
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "history") {
    if (payload.room === state.activeRoom) {
      renderMessageHistory(payload.messages || []);
    }
    return;
  }

  if (payload.type === "stream_state") {
    if (payload.room === state.activeRoom) {
      setRemoteStreamState(payload.active, payload.username || "", payload.mode || "");
    }
    return;
  }

  if (payload.type === "stream_started") {
    if (payload.room === state.activeRoom) {
      setRemoteStreamState(true, payload.username || "", payload.mode || "");
      if (payload.username !== state.username) {
        appendSystemMessage(`${payload.username} memulai live stream.`);
      }
    }
    return;
  }

  if (payload.type === "stream_stopped") {
    if (payload.room === state.activeRoom) {
      handleStreamStopped(payload);
    }
    return;
  }

  if (payload.type === "stream_error") {
    appendSystemMessage(payload.message || "Live stream gagal diproses.");
    if (payload.code === "STREAM_BUSY") {
      stopLocalStream(true);
      if (payload.username) {
        setRemoteStreamState(true, payload.username, payload.mode || "");
      }
    }
    renderStreamPanel();
    return;
  }

  if (payload.type === "stream_waiting") {
    showStreamViewer();
    elements.streamEmpty.textContent = `Menghubungkan ke live stream ${payload.username}...`;
    renderStreamPanel();
    return;
  }

  if (payload.type === "stream_watch") {
    createOfferForViewer(payload.viewer);
    return;
  }

  if (payload.type === "webrtc_offer") {
    handleWebrtcOffer(payload);
    return;
  }

  if (payload.type === "webrtc_answer") {
    handleWebrtcAnswer(payload);
    return;
  }

  if (payload.type === "webrtc_ice") {
    handleWebrtcIce(payload);
    return;
  }

  if (payload.type === "history_cleared") {
    if (payload.room === state.activeRoom) {
      elements.messageList.innerHTML = "";
      appendSystemMessage("Isi chat room ini sudah dibersihkan.");
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "file_deleted") {
    if (payload.room === state.activeRoom) {
      removeAttachmentMessage(payload.fileId);
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "rooms") {
    state.rooms = payload.rooms || state.rooms;
    state.defaultRoom = payload.defaultRoom || state.defaultRoom;
    if (!state.rooms.includes(state.activeRoom)) {
      switchRoom(state.defaultRoom);
    }
    renderRooms();
    return;
  }

  if (payload.type === "room_renamed") {
    if (payload.oldRoom === state.activeRoom) {
      state.activeRoom = payload.room;
      localStorage.setItem("nettalk.room", state.activeRoom);
      renderActiveRoom();
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "room_deleted") {
    if (payload.room === state.activeRoom) {
      state.activeRoom = payload.fallbackRoom;
      localStorage.setItem("nettalk.room", state.activeRoom);
      renderActiveRoom();
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "users") {
    renderUsers(payload.users || []);
    return;
  }

  if (payload.type === "message" || payload.type === "attachment") {
    appendMessage(payload);
    if (payload.type === "attachment") {
      loadSharedFiles();
    }
    return;
  }

  if (payload.type === "system") {
    appendSystemMessage(payload.message, payload.timestamp);
  }
}

async function switchRoom(room) {
  if (room === state.activeRoom) {
    return;
  }
  discardAudioRecording();
  if (state.stream.isStreaming) {
    await stopScreenShare();
  } else {
    resetStreamSession();
  }
  state.activeRoom = room;
  localStorage.setItem("nettalk.room", room);
  elements.messageList.innerHTML = "";
  renderUsers([]);
  renderRooms();
  renderActiveRoom();
  await Promise.all([loadRoomHistory(), loadSharedFiles()]);
  connectSocket();
}

async function clearRoomChat() {
  if (!confirm(`Bersihkan semua isi chat dan daftar file di room #${state.activeRoom}?`)) {
    return;
  }
  const result = await sendJson(`/api/rooms/${encodeURIComponent(state.activeRoom)}/clear`, "POST");
  if (result && !state.connected) {
    elements.messageList.innerHTML = "";
    appendSystemMessage("Isi chat room ini sudah dibersihkan.");
  }
  await loadSharedFiles();
}

function sendSocket(payload, showError = true) {
  if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
    if (showError) {
      appendSystemMessage("Koneksi WebSocket belum aktif.");
    }
    return false;
  }
  state.socket.send(JSON.stringify(payload));
  return true;
}

function togglePlusMenu() {
  elements.plusMenu.hidden = !elements.plusMenu.hidden;
  elements.plusMenuButton.setAttribute("aria-expanded", String(!elements.plusMenu.hidden));
  renderPlusMenuState();
}

function closePlusMenu() {
  elements.plusMenu.hidden = true;
  elements.plusMenuButton.setAttribute("aria-expanded", "false");
}

function renderPlusMenuState() {
  const isOwnStream = state.stream.active && state.stream.streamer === state.username;
  elements.shareScreenMenuButton.disabled =
    !state.connected || (state.stream.active && !isOwnStream);
  elements.shareScreenMenuButton.querySelector("span").textContent =
    state.stream.isStreaming ? "Stop Live Stream" : "Share Screen";

  elements.audioMenuButton.disabled =
    !state.connected || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined";
  elements.audioMenuText.textContent = state.audio.isRecording ? "Lihat Rekaman" : "Rekam Audio";
  elements.audioMenuButton.classList.toggle("recording", state.audio.isRecording);
}

function renderStreamPanel() {
  const isOwnStream = state.stream.active && state.stream.streamer === state.username;
  const hasVideo = Boolean(elements.streamVideo.srcObject);
  const canWatch = state.stream.active && !isOwnStream && !state.stream.isWatching;
  elements.streamStage.classList.toggle("has-video", hasVideo);
  elements.streamCallout.hidden = !canWatch;
  elements.watchStreamButton.disabled = !state.connected || !canWatch;
  if (canWatch) {
    elements.streamCalloutText.textContent = `${state.stream.streamer} sedang membagikan layar di #${state.activeRoom}.`;
  }

  if (state.stream.isStreaming) {
    elements.streamStatus.textContent = `Kamu sedang live di #${state.activeRoom}.`;
    elements.streamEmpty.textContent = "Preview live stream kamu akan tampil di sini.";
  } else if (state.stream.active) {
    elements.streamStatus.textContent = `${state.stream.streamer} sedang live di #${state.activeRoom}.`;
    elements.streamEmpty.textContent = state.stream.isWatching
      ? `Menghubungkan ke live stream ${state.stream.streamer}...`
      : "Klik Watch untuk menonton live stream.";
  } else {
    elements.streamStatus.textContent = "Belum ada live stream.";
    elements.streamEmpty.textContent = "Live stream akan tampil di sini.";
  }

  elements.stopStreamButton.hidden = !state.stream.isStreaming;
  elements.closeStreamViewerButton.hidden = state.stream.isStreaming;
  elements.fullscreenStreamButton.hidden = state.stream.isStreaming || !state.stream.active || isOwnStream;
  if (!state.stream.active && !state.stream.isStreaming && !state.stream.isWatching && !hasVideo) {
    elements.streamViewer.hidden = true;
    elements.streamCallout.hidden = true;
  }
  renderPlusMenuState();
}

function setRemoteStreamState(isActive, username, mode) {
  if (!isActive) {
    resetStreamSession();
    return;
  }

  const changedStreamer = state.stream.streamer && state.stream.streamer !== username;
  if (changedStreamer) {
    closeAllPeerConnections();
    setStreamVideo(null);
    state.stream.remoteStream = null;
    state.stream.isWatching = false;
  }

  state.stream.active = true;
  state.stream.streamer = username;
  state.stream.mode = mode || state.stream.mode;
  if (username !== state.username) {
    state.stream.isStreaming = false;
  }
  renderStreamPanel();
}

async function startScreenShare() {
  if (!state.connected) {
    appendSystemMessage("Hubungkan chat terlebih dahulu sebelum live stream.");
    return;
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    appendSystemMessage("Browser ini belum mendukung fitur screen sharing.");
    return;
  }
  if (state.stream.active && state.stream.streamer !== state.username) {
    appendSystemMessage(`Room ini sedang live oleh ${state.stream.streamer}.`);
    return;
  }

  try {
    closeAllPeerConnections();
    const stream = await navigator.mediaDevices.getDisplayMedia(getDisplayMediaOptions());
    state.stream.localStream = stream;
    state.stream.remoteStream = null;
    state.stream.active = true;
    state.stream.streamer = state.username;
    state.stream.isStreaming = true;
    state.stream.isWatching = false;
    setStreamVideo(stream, true);
    showStreamViewer();

    stream.getVideoTracks().forEach((track) => {
      track.addEventListener("ended", () => {
        if (state.stream.isStreaming) {
          stopScreenShare();
        }
      });
    });

    sendSocket({ type: "stream_start", mode: state.stream.mode });
    renderStreamPanel();
  } catch (error) {
    const message = error.name === "NotAllowedError"
      ? "Izin share screen dibatalkan."
      : `Share screen gagal: ${error.message}`;
    appendSystemMessage(message);
    stopLocalStream(true);
  }
}

function getDisplayMediaOptions() {
  return {
    video: {
      frameRate: { ideal: 30, max: 60 },
      width: { ideal: 1920, max: 2560 },
      height: { ideal: 1080, max: 1440 },
    },
    audio: true,
  };
}

async function watchStream() {
  if (!state.connected) {
    appendSystemMessage("Hubungkan chat terlebih dahulu sebelum menonton live stream.");
    return;
  }
  if (!state.stream.active) {
    appendSystemMessage("Belum ada live stream aktif di room ini.");
    return;
  }
  if (state.stream.streamer === state.username) {
    appendSystemMessage("Kamu sedang menjadi broadcaster di room ini.");
    return;
  }

  closeAllPeerConnections();
  state.stream.remoteStream = null;
  state.stream.isWatching = true;
  setStreamVideo(null);
  showStreamViewer();
  renderStreamPanel();
  sendSocket({ type: "stream_watch" });
}

function handleStreamStopped(payload) {
  const stoppedBy = payload.username || state.stream.streamer || "Broadcaster";
  stopLocalStream(true);
  appendSystemMessage(`Live stream ${stoppedBy} sudah berhenti.`);
}

async function createOfferForViewer(viewer) {
  if (!state.stream.isStreaming || !state.stream.localStream) {
    return;
  }

  try {
    const peer = createPeerConnection(viewer);
    state.stream.localStream.getTracks().forEach((track) => {
      if (track.kind === "video") {
        track.contentHint = "detail";
      }
      const sender = peer.addTrack(track, state.stream.localStream);
      if (track.kind === "video") {
        tuneVideoSender(sender);
      }
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    sendSocket({
      type: "webrtc_offer",
      target: viewer,
      description: peer.localDescription,
    });
  } catch (error) {
    appendSystemMessage(`Gagal membuat koneksi live stream untuk ${viewer}: ${error.message}`);
  }
}

function tuneVideoSender(sender) {
  if (!sender?.getParameters || !sender.setParameters) {
    return;
  }

  const parameters = sender.getParameters();
  parameters.degradationPreference = "maintain-resolution";
  parameters.encodings = parameters.encodings?.length ? parameters.encodings : [{}];
  parameters.encodings[0] = {
    ...parameters.encodings[0],
    maxBitrate: 6_000_000,
    maxFramerate: 30,
    scaleResolutionDownBy: 1,
  };
  sender.setParameters(parameters).catch(() => {});
}

async function handleWebrtcOffer(payload) {
  if (!payload.description || !payload.from) {
    return;
  }

  try {
    state.stream.active = true;
    state.stream.streamer = payload.from;
    state.stream.isWatching = true;
    showStreamViewer();
    const peer = createPeerConnection(payload.from);
    await peer.setRemoteDescription(new RTCSessionDescription(payload.description));
    await flushPendingCandidates(payload.from);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    sendSocket({
      type: "webrtc_answer",
      target: payload.from,
      description: peer.localDescription,
    });
    renderStreamPanel();
  } catch (error) {
    appendSystemMessage(`Gagal menerima live stream: ${error.message}`);
    stopLocalStream(false);
  }
}

async function handleWebrtcAnswer(payload) {
  const peer = state.stream.peerConnections.get(payload.from);
  if (!peer || !payload.description) {
    return;
  }

  try {
    await peer.setRemoteDescription(new RTCSessionDescription(payload.description));
    await flushPendingCandidates(payload.from);
  } catch (error) {
    appendSystemMessage(`Gagal menyambungkan viewer ${payload.from}: ${error.message}`);
  }
}

async function handleWebrtcIce(payload) {
  if (!payload.from || !payload.candidate) {
    return;
  }

  const peer = state.stream.peerConnections.get(payload.from);
  if (!peer || !peer.remoteDescription) {
    queuePendingCandidate(payload.from, payload.candidate);
    return;
  }

  try {
    await peer.addIceCandidate(new RTCIceCandidate(payload.candidate));
  } catch (error) {
    appendSystemMessage(`ICE candidate dari ${payload.from} gagal diproses: ${error.message}`);
  }
}

function createPeerConnection(remoteUser) {
  closePeerConnection(remoteUser);
  const peer = new RTCPeerConnection(RTC_CONFIG);
  state.stream.peerConnections.set(remoteUser, peer);

  peer.addEventListener("icecandidate", (event) => {
    if (event.candidate) {
      sendSocket({
        type: "webrtc_ice",
        target: remoteUser,
        candidate: event.candidate,
      }, false);
    }
  });

  peer.addEventListener("track", (event) => {
    if (state.stream.isStreaming) {
      return;
    }
    const [stream] = event.streams;
    if (stream) {
      state.stream.remoteStream = stream;
      state.stream.isWatching = true;
      setStreamVideo(stream, false);
      renderStreamPanel();
    }
  });

  peer.addEventListener("connectionstatechange", () => {
    if (["failed", "closed", "disconnected"].includes(peer.connectionState)) {
      closePeerConnection(remoteUser);
      if (!state.stream.isStreaming && state.stream.isWatching) {
        state.stream.isWatching = false;
        state.stream.remoteStream = null;
        setStreamVideo(null);
        renderStreamPanel();
      }
    }
  });

  return peer;
}

function queuePendingCandidate(remoteUser, candidate) {
  const queued = state.stream.pendingCandidates.get(remoteUser) || [];
  queued.push(candidate);
  state.stream.pendingCandidates.set(remoteUser, queued);
}

async function flushPendingCandidates(remoteUser) {
  const peer = state.stream.peerConnections.get(remoteUser);
  const queued = state.stream.pendingCandidates.get(remoteUser) || [];
  if (!peer || !queued.length) {
    return;
  }

  state.stream.pendingCandidates.delete(remoteUser);
  for (const candidate of queued) {
    await peer.addIceCandidate(new RTCIceCandidate(candidate));
  }
}

async function stopScreenShare() {
  if (state.stream.stopInProgress) {
    return;
  }
  state.stream.stopInProgress = true;
  const shouldNotifyServer = state.stream.isStreaming;
  if (shouldNotifyServer) {
    sendSocket({ type: "stream_stop" }, false);
  }
  stopLocalStream(true);
  state.stream.stopInProgress = false;
}

function handleSocketClosedForStream() {
  if (state.stream.isStreaming || state.stream.isWatching || state.stream.active) {
    resetStreamSession();
  }
}

function resetStreamSession() {
  stopLocalStream(true);
}

function stopLocalStream(clearActive) {
  if (state.stream.localStream) {
    state.stream.localStream.getTracks().forEach((track) => track.stop());
  }
  closeAllPeerConnections();
  state.stream.localStream = null;
  state.stream.remoteStream = null;
  state.stream.isStreaming = false;
  state.stream.isWatching = false;
  state.stream.pendingCandidates.clear();
  if (clearActive) {
    state.stream.active = false;
    state.stream.streamer = "";
  }
  setStreamVideo(null);
  renderStreamPanel();
}

function showStreamViewer() {
  elements.streamViewer.hidden = false;
}

function hideStreamViewer() {
  if (state.stream.isStreaming) {
    return;
  }
  if (state.stream.isWatching) {
    closeAllPeerConnections();
    state.stream.remoteStream = null;
    state.stream.isWatching = false;
    setStreamVideo(null);
    renderStreamPanel();
  }
  elements.streamViewer.hidden = true;
}

async function openStreamFullscreen() {
  if (!state.stream.active || state.stream.isStreaming) {
    return;
  }

  try {
    if (elements.streamStage.requestFullscreen) {
      await elements.streamStage.requestFullscreen();
    } else if (elements.streamVideo.requestFullscreen) {
      await elements.streamVideo.requestFullscreen();
    } else if (elements.streamVideo.webkitEnterFullscreen) {
      elements.streamVideo.webkitEnterFullscreen();
    }
  } catch {
    appendSystemMessage("Fullscreen tidak dapat dibuka oleh browser.");
  }
}

function closePeerConnection(remoteUser) {
  const peer = state.stream.peerConnections.get(remoteUser);
  if (peer) {
    peer.close();
    state.stream.peerConnections.delete(remoteUser);
  }
  state.stream.pendingCandidates.delete(remoteUser);
}

function closeAllPeerConnections() {
  state.stream.peerConnections.forEach((peer) => peer.close());
  state.stream.peerConnections.clear();
  state.stream.pendingCandidates.clear();
}

function setStreamVideo(stream, muted = true) {
  elements.streamVideo.pause();
  elements.streamVideo.srcObject = stream;
  elements.streamVideo.muted = muted;
  elements.streamStage.classList.toggle("has-video", Boolean(stream));
  if (stream) {
    showStreamViewer();
    elements.streamVideo.play().catch(() => {});
  }
}

function renderRooms() {
  elements.roomList.innerHTML = "";
  state.rooms.forEach((room) => {
    const item = document.createElement("div");
    item.className = `room-item${room === state.activeRoom ? " active" : ""}`;

    const roomButton = document.createElement("button");
    roomButton.className = "room-button";
    roomButton.type = "button";
    roomButton.innerHTML = `<span class="room-label"># ${escapeHtml(room)}</span>`;
    roomButton.addEventListener("click", () => switchRoom(room));

    const actions = document.createElement("div");
    actions.className = "room-actions";
    actions.innerHTML = `
      <button class="mini-button" type="button" title="Edit room" aria-label="Edit room">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
      </button>
      <button class="mini-button danger" type="button" title="Hapus room" aria-label="Hapus room">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6h18" />
          <path d="M8 6V4h8v2" />
          <path d="M19 6l-1 14H6L5 6" />
          <path d="M10 11v5" />
          <path d="M14 11v5" />
        </svg>
      </button>
    `;
    actions.children[0].addEventListener("click", () => renameRoom(room));
    actions.children[1].addEventListener("click", () => deleteRoom(room));

    item.append(roomButton, actions);
    elements.roomList.appendChild(item);
  });
}

function renderActiveRoom() {
  elements.activeRoomTitle.textContent = state.activeRoom;
  elements.roomInfoName.textContent = `# ${state.activeRoom}`;
}

function renderUsers(users) {
  elements.onlineCount.textContent = users.length;
  elements.userList.innerHTML = "";
  if (!users.length) {
    elements.userList.innerHTML = `<li class="muted-item">Belum ada user online.</li>`;
    return;
  }
  users.forEach((user) => {
    const item = document.createElement("li");
    item.textContent = user;
    elements.userList.appendChild(item);
  });
}

async function sendComposer(event) {
  event.preventDefault();
  const message = elements.messageInput.value.trim();
  const file = elements.fileInput.files[0];

  if (!state.connected || !state.socket || state.socket.readyState !== WebSocket.OPEN) {
    appendSystemMessage("Hubungkan chat terlebih dahulu sebelum mengirim pesan.");
    return;
  }

  if (file) {
    await uploadAttachment(file, message);
    return;
  }

  if (!message) {
    return;
  }

  sendSocket({ type: "message", message });
  elements.messageInput.value = "";
  elements.messageInput.focus();
}

async function uploadAttachment(file, message) {
  const formData = new FormData();
  formData.append("room", state.activeRoom);
  formData.append("username", state.username);
  formData.append("message", message);
  formData.append("file", file);

  setComposerBusy(true);
  try {
    const response = await fetch("/api/files/upload", {
      method: "POST",
      body: formData,
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Upload gagal.");
    }
    elements.messageInput.value = "";
    elements.fileInput.value = "";
    renderSelectedFile();
    await loadSharedFiles();
  } catch (error) {
    appendSystemMessage(error.message);
  } finally {
    setComposerBusy(false);
  }
}

async function toggleAudioRecording() {
  if (state.audio.isRecording) {
    showAudioOverlay();
    return;
  }
  await startAudioRecording();
}

async function startAudioRecording() {
  if (!state.connected || !state.socket || state.socket.readyState !== WebSocket.OPEN) {
    appendSystemMessage("Hubungkan chat terlebih dahulu sebelum merekam audio.");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    appendSystemMessage("Browser ini belum mendukung perekaman audio.");
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = getAudioMimeType();
    const options = mimeType ? { mimeType } : undefined;
    const mediaRecorder = new MediaRecorder(stream, options);
    state.audio.chunks = [];
    state.audio.stream = stream;
    state.audio.mediaRecorder = mediaRecorder;
    state.audio.discardNext = false;

    mediaRecorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) {
        state.audio.chunks.push(event.data);
      }
    });

    mediaRecorder.addEventListener("stop", async () => {
      const type = mediaRecorder.mimeType || mimeType || "audio/webm";
      const extension = type.includes("ogg") ? "ogg" : "webm";
      const blob = new Blob(state.audio.chunks, { type });
      const shouldDiscard = state.audio.discardNext;
      cleanupAudioRecording();
      if (shouldDiscard) {
        return;
      }
      if (!blob.size) {
        appendSystemMessage("Rekaman audio kosong.");
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = new File([blob], `audio-${stamp}.${extension}`, { type });
      await uploadAttachment(file, elements.messageInput.value.trim());
    });

    mediaRecorder.start();
    state.audio.isRecording = true;
    state.audio.startedAt = Date.now();
    showAudioOverlay();
    startAudioTimer();
    renderPlusMenuState();
  } catch (error) {
    const message = error.name === "NotAllowedError"
      ? "Izin microphone dibatalkan."
      : `Perekaman audio gagal: ${error.message}`;
    appendSystemMessage(message);
    cleanupAudioRecording();
  }
}

function stopAudioRecording() {
  if (!state.audio.mediaRecorder || state.audio.mediaRecorder.state === "inactive") {
    cleanupAudioRecording();
    return;
  }
  state.audio.mediaRecorder.stop();
}

function cleanupAudioRecording() {
  if (state.audio.stream) {
    state.audio.stream.getTracks().forEach((track) => track.stop());
  }
  stopAudioTimer();
  hideAudioOverlay();
  state.audio.chunks = [];
  state.audio.mediaRecorder = null;
  state.audio.stream = null;
  state.audio.isRecording = false;
  state.audio.discardNext = false;
  state.audio.startedAt = 0;
  renderPlusMenuState();
}

function discardAudioRecording() {
  if (!state.audio.mediaRecorder || state.audio.mediaRecorder.state === "inactive") {
    cleanupAudioRecording();
    return;
  }
  state.audio.discardNext = true;
  state.audio.mediaRecorder.stop();
}

function showAudioOverlay() {
  elements.audioOverlay.hidden = false;
}

function hideAudioOverlay() {
  elements.audioOverlay.hidden = true;
}

function startAudioTimer() {
  stopAudioTimer();
  updateAudioTimer();
  state.audio.timerInterval = setInterval(updateAudioTimer, 500);
}

function updateAudioTimer() {
  if (!state.audio.startedAt) {
    elements.audioTimer.textContent = "00:00";
    return;
  }
  const elapsed = Math.floor((Date.now() - state.audio.startedAt) / 1000);
  const minutes = String(Math.floor(elapsed / 60)).padStart(2, "0");
  const seconds = String(elapsed % 60).padStart(2, "0");
  elements.audioTimer.textContent = `${minutes}:${seconds}`;
}

function stopAudioTimer() {
  if (state.audio.timerInterval) {
    clearInterval(state.audio.timerInterval);
  }
  state.audio.timerInterval = null;
  elements.audioTimer.textContent = "00:00";
}

function getAudioMimeType() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function setComposerBusy(isBusy) {
  elements.chatForm.querySelectorAll("button, input").forEach((item) => {
    if (item.id !== "messageInput") {
      item.disabled = isBusy;
    }
  });
}

function renderSelectedFile() {
  const file = elements.fileInput.files[0];
  elements.selectedFile.textContent = file ? `${file.name} (${formatSize(file.size)})` : "";
}

function appendMessage(payload) {
  const isMine = payload.username === state.username;
  const message = document.createElement("article");
  message.className = `message${isMine ? " mine" : ""}`;
  message.innerHTML = `
    <div class="message-meta">
      <span>${escapeHtml(payload.username || "Unknown")}</span>
      <span>${formatTime(payload.timestamp)}</span>
    </div>
    ${payload.message ? `<div class="message-text">${escapeHtml(payload.message)}</div>` : ""}
    ${payload.attachment ? renderAttachment(payload.attachment) : ""}
  `;
  elements.messageList.appendChild(message);
  scrollMessagesToBottom();
}

function renderMessageHistory(messages) {
  elements.messageList.innerHTML = "";
  if (!messages.length) {
    return;
  }
  messages.forEach((payload) => appendMessage(payload));
}

async function loadRoomHistory() {
  try {
    const response = await fetch(`/api/messages?room=${encodeURIComponent(state.activeRoom)}`);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.detail || "Gagal memuat history room.");
    }
    renderMessageHistory(data.items || []);
  } catch (error) {
    elements.messageList.innerHTML = "";
    appendSystemMessage(error.message);
  }
}

function appendSystemMessage(message, timestamp = new Date().toISOString()) {
  const item = document.createElement("article");
  item.className = "message system";
  item.innerHTML = `
    <div class="message-meta">
      <span>System</span>
      <span>${formatTime(timestamp)}</span>
    </div>
    <div class="message-text">${escapeHtml(message)}</div>
  `;
  elements.messageList.appendChild(item);
  scrollMessagesToBottom();
}

function renderAttachment(file) {
  const safeName = escapeHtml(file.name);
  const safeUrl = escapeAttribute(file.url);
  const safeDownload = escapeAttribute(file.downloadUrl);
  const meta = `${escapeHtml(file.sizeLabel)} - ${escapeHtml(file.contentType)}`;

  if (file.kind === "image") {
    return `
      <div class="attachment" data-file-id="${escapeAttribute(file.id)}">
        <a href="${safeDownload}" class="attachment-title">${safeName}</a>
        <img class="attachment-image" src="${safeUrl}" alt="${safeName}" loading="lazy" />
        <div class="attachment-meta">${meta}</div>
      </div>
    `;
  }

  if (file.kind === "video") {
    return `
      <div class="attachment" data-file-id="${escapeAttribute(file.id)}">
        <a href="${safeDownload}" class="attachment-title">${safeName}</a>
        <video class="attachment-video" src="${safeUrl}" controls preload="metadata"></video>
        <div class="attachment-meta">${meta}</div>
      </div>
    `;
  }

  if (file.kind === "audio") {
    return `
      <div class="attachment" data-file-id="${escapeAttribute(file.id)}">
        <a href="${safeDownload}" class="attachment-title">${safeName}</a>
        <audio class="attachment-audio" src="${safeUrl}" controls></audio>
        <div class="attachment-meta">${meta}</div>
      </div>
    `;
  }

  return `
    <a class="file-card" href="${safeDownload}" data-file-id="${escapeAttribute(file.id)}">
      <span class="file-icon">FILE</span>
      <span>
        <strong>${safeName}</strong>
        <small>${meta}</small>
      </span>
    </a>
  `;
}

async function loadSharedFiles() {
  try {
    const response = await fetch(`/api/files?room=${encodeURIComponent(state.activeRoom)}`);
    const data = await response.json();
    renderSharedFiles(data.items || []);
  } catch {
    renderSharedFiles([]);
  }
}

function renderSharedFiles(files) {
  if (!files.length) {
    elements.sharedFileList.innerHTML = `<div class="empty-panel">Belum ada file dibagikan.</div>`;
    return;
  }

  elements.sharedFileList.innerHTML = "";
  files.forEach((file) => {
    const item = document.createElement("article");
    item.className = "shared-file";
    item.innerHTML = `
      <div class="shared-file-body">
        <span class="shared-kind">${escapeHtml(file.kind)}</span>
        <strong>${escapeHtml(file.name)}</strong>
        <small>${escapeHtml(file.sizeLabel)} oleh ${escapeHtml(file.username)}</small>
      </div>
      <div class="shared-file-actions">
        <a class="mini-button" href="${escapeAttribute(file.url)}" target="_blank" rel="noreferrer" title="Lihat file" aria-label="Lihat file">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </a>
        <a class="mini-button" href="${escapeAttribute(file.downloadUrl)}" title="Download file" aria-label="Download file">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 3v12" />
            <path d="m7 10 5 5 5-5" />
            <path d="M5 21h14" />
          </svg>
        </a>
        <button class="mini-button danger" type="button" title="Hapus file" aria-label="Hapus file">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6h18" />
            <path d="M8 6V4h8v2" />
            <path d="M19 6l-1 14H6L5 6" />
            <path d="M10 11v5" />
            <path d="M14 11v5" />
          </svg>
        </button>
      </div>
    `;
    item.querySelector("button").addEventListener("click", () => deleteSharedFile(file));
    elements.sharedFileList.appendChild(item);
  });
}

async function deleteSharedFile(file) {
  if (!confirm(`Hapus file ${file.name}? Pesan attachment file ini juga akan dihapus dari history chat.`)) {
    return;
  }
  const result = await sendJson(`/api/files/${encodeURIComponent(file.id)}`, "DELETE");
  if (!result) {
    return;
  }
  removeAttachmentMessage(file.id);
  await loadSharedFiles();
}

function removeAttachmentMessage(fileId) {
  const attachment = elements.messageList.querySelector(`[data-file-id="${CSS.escape(fileId)}"]`);
  const message = attachment?.closest(".message");
  if (message) {
    message.remove();
  } else {
    loadRoomHistory();
  }
}

function scrollMessagesToBottom() {
  elements.messageList.scrollTop = elements.messageList.scrollHeight;
}

function setConnectionState(className, text) {
  elements.connectionPill.className = `connection-pill ${className}`;
  elements.connectionText.textContent = text;
  elements.disconnectButton.textContent = className === "connected" || className === "reconnecting" ? "Disconnect" : "Connect";
}

function openNameDialog() {
  elements.nameInput.value = state.username;
  if (typeof elements.nameDialog.showModal === "function") {
    elements.nameDialog.showModal();
  } else {
    const username = prompt("Nama kamu:", state.username || "Guest");
    state.username = cleanUsername(username || "Guest");
    localStorage.setItem("nettalk.username", state.username);
    connectSocket();
  }
  setTimeout(() => elements.nameInput.focus(), 80);
}

function cleanUsername(username) {
  return username.replace(/[^a-zA-Z0-9_. -]/g, "").trim().slice(0, 24);
}

function formatTime(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatSize(size) {
  const units = ["B", "KB", "MB", "GB"];
  let value = Number(size);
  for (const unit of units) {
    if (value < 1024 || unit === units[units.length - 1]) {
      return unit === "B" ? `${value} ${unit}` : `${value.toFixed(1)} ${unit}`;
    }
    value /= 1024;
  }
  return `${size} B`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttribute(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

function getClientId() {
  const existing = sessionStorage.getItem("nettalk.clientId");
  if (existing) {
    return existing;
  }
  const next = window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  sessionStorage.setItem("nettalk.clientId", next);
  return next;
}

init();
