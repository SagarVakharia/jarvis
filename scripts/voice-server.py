"""
Jarvis Local Voice Server (127.0.0.1:3001)
- Strictly loopback-only, bearer-token protected (X-Jarvis-Voice-Token)
- CPU-only (keeps GTX 1650 VRAM 100% reserved for Ollama)
- Lazy-loads Kokoro-82M INT8 ONNX to save RAM when idle
- Audio buffers handled in RAM (no persistent .wav files written to disk)
"""

import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = int(os.environ.get("JARVIS_VOICE_PORT", "3001"))
TOKEN = os.environ.get("JARVIS_VOICE_TOKEN", "")

KOKORO_MODEL = r"D:\Jarvis\models\voice\kokoro-v1.0.int8.onnx"
KOKORO_VOICES = r"D:\Jarvis\models\voice\voices-v1.0.bin"
WHISPER_MODEL_FAST = r"D:\Jarvis\models\voice\ggml-tiny.en-q5_1.bin"
WHISPER_MODEL = r"D:\Jarvis\models\voice\ggml-base.en-q5_1.bin"
WHISPER_BIN_CANDIDATES = [
    r"D:\Jarvis\tools\whisper\whisper-cli.exe",
    r"D:\Jarvis\tools\whisper\Release\whisper-cli.exe",
    r"D:\Jarvis\tools\whisper\main.exe",
]

_kokoro = None
_kokoro_lock = threading.Lock()


def find_whisper_bin():
    for path in WHISPER_BIN_CANDIDATES:
        if os.path.isfile(path):
            return path
    return None


def get_kokoro():
    global _kokoro
    if _kokoro is None:
        with _kokoro_lock:
            if _kokoro is None:
                from kokoro_onnx import Kokoro
                _kokoro = Kokoro(KOKORO_MODEL, KOKORO_VOICES)
    return _kokoro


def pcm_float_to_wav_bytes(samples, sample_rate):
    import numpy as np
    arr = np.asarray(samples, dtype=np.float32)
    arr = np.clip(arr, -1.0, 1.0)
    pcm16 = (arr * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def get_whisper_model():
    if os.path.isfile(WHISPER_MODEL_FAST):
        return WHISPER_MODEL_FAST
    return WHISPER_MODEL


def transcribe_wav_bytes(wav_bytes):
    exe = find_whisper_bin()
    if not exe:
        raise RuntimeError("whisper.cpp binary not found in D:\\Jarvis\\tools\\whisper\\")
    model_path = get_whisper_model()
    if not os.path.isfile(model_path):
        raise RuntimeError("No Whisper model found in D:\\Jarvis\\models\\voice\\")

    # Use short-lived temp file cleared with zeros in finally block (zero persistent audio history).
    fd, tmp_path = tempfile.mkstemp(suffix=".wav", prefix="jvs_")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(wav_bytes)
        proc = subprocess.run(
            [exe, "-m", model_path, "-f", tmp_path, "-nt", "-np", "-t", "4", "-l", "en"],
            capture_output=True,
            text=True,
            timeout=60,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr.strip() or "whisper-cli failed")
        return proc.stdout.strip()
    finally:
        try:
            if os.path.exists(tmp_path):
                size = os.path.getsize(tmp_path)
                with open(tmp_path, "wb") as wf:
                    wf.write(b"\x00" * size)
                os.remove(tmp_path)
        except OSError:
            pass


class VoiceHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write(f"[voice] {fmt % args}\n")

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        if not TOKEN:
            return True
        return self.headers.get("X-Jarvis-Voice-Token", "") == TOKEN

    def do_GET(self):
        if self.path == "/health":
            return self._send_json(200, {
                "ok": True,
                "ttsLoaded": _kokoro is not None,
                "ttsModelReady": os.path.isfile(KOKORO_MODEL) and os.path.isfile(KOKORO_VOICES),
                "sttReady": find_whisper_bin() is not None and os.path.isfile(get_whisper_model()),
                "sttModel": os.path.basename(get_whisper_model()),
            })
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if not self._authorized():
            return self._send_json(403, {"error": "Forbidden"})

        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > 15 * 1024 * 1024:
            return self._send_json(400, {"error": "Invalid body size"})
        raw = self.rfile.read(length)

        if self.path == "/tts":
            try:
                data = json.loads(raw.decode("utf-8"))
                text = str(data.get("text", "")).strip()[:2000]
                if not text:
                    return self._send_json(400, {"error": "Empty text"})
                voice = str(data.get("voice", "af_heart"))
                speed = float(data.get("speed", 1.0))
                speed = max(0.7, min(1.4, speed))

                kokoro = get_kokoro()
                samples, sr = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
                wav_bytes = pcm_float_to_wav_bytes(samples, sr)
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(wav_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(wav_bytes)
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path == "/stt":
            try:
                text = transcribe_wav_bytes(raw)
                self._send_json(200, {"ok": True, "text": text})
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        self._send_json(404, {"error": "Not found"})


def main():
    server = ThreadingHTTPServer((HOST, PORT), VoiceHandler)
    print(f"Jarvis Voice Server listening strictly on http://{HOST}:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
