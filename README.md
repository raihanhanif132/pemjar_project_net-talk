# NetTalk Mini Discord

NetTalk Mini Discord adalah aplikasi web untuk project Pemrograman Jaringan. Aplikasi ini memakai WebSocket untuk chat realtime dan HTTP multipart upload untuk berbagi gambar, dokumen, audio, video, dan file lain.

## Fitur

- Chat realtime per room/channel menggunakan WebSocket.
- Tambah, edit nama, dan hapus room.
- Disconnect dan connect ulang langsung dari web.
- Nama user yang sedang online tidak bisa dipakai oleh user lain.
- Isi chat dan attachment room tetap tersimpan selama server masih berjalan walaupun user keluar room.
- Tombol bersihkan chat untuk menghapus isi chat dan daftar shared files pada room aktif.
- Upload gambar, video, audio, dokumen, ZIP, dan file umum lain melalui HTTP.
- Preview gambar, video, dan audio langsung di chat.
- Download attachment melalui endpoint HTTP.
- Lihat, download, dan hapus file dari panel Shared Files.
- Panel user online dan daftar shared files per room.

## Struktur Folder

```text
.
|-- app/
|   |-- main.py
|   |-- services/
|   |   |-- chat_manager.py
|   |   |-- file_store.py
|   |   `-- room_store.py
|   |-- static/
|   |   |-- css/
|   |   |   `-- styles.css
|   |   `-- js/
|   |       `-- app.js
|   `-- templates/
|       `-- index.html
|-- storage/
|   |-- data/
|   `-- uploads/
|-- requirements.txt
|-- run_dev.ps1
`-- README.md
```

## Cara Menjalankan

Jalankan perintah dari folder root project:

```text
C:\Users\ACER\Documents\Dokumen Kuliah\Semester 8\Pemrograman Jaringan\Project
```

### PowerShell atau Terminal VS Code

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

Lalu buka:

```text
http://127.0.0.1:8000
```

### CMD

```cmd
python -m venv .venv
.venv\Scripts\activate.bat
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### Cara Cepat Di PowerShell

```powershell
.\run_dev.ps1
```

## Cara Demo Dua User

1. Buka `http://127.0.0.1:8000` di tab pertama dan login sebagai `Andi`.
2. Buka tab kedua atau incognito dan login sebagai `Budi`.
3. Pastikan keduanya berada di room yang sama, misalnya `general`.
4. Kirim pesan atau upload file dari salah satu tab.
5. Pesan dan attachment akan muncul realtime di tab lain.

## Demo Antar Laptop Dalam Satu Wi-Fi

Di laptop server:

```powershell
python -m uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Cari IP laptop server:

```powershell
ipconfig
```

Di laptop lain, buka:

```text
http://IP-LAPTOP-SERVER:8000
```

Contoh:

```text
http://192.168.1.10:8000
```

## Catatan

- File upload disimpan di `storage/uploads`.
- Batas ukuran file adalah 50 MB per upload.
- Metadata room disimpan di `storage/data`. History chat, daftar shared files, dan file upload dikosongkan otomatis setiap server baru dijalankan agar demo selalu mulai dari kondisi bersih.
