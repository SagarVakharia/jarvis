"""
Jarvis v3.1 Headless Background Wake Daemon
- Zero Chrome / zero clicks required after Windows login
- Captures 16 kHz mono mic audio in RAM via sounddevice with energy-gated VAD
- Uses local voice-server (127.0.0.1:3001) for Whisper tiny.en STT & Kokoro TTS
- Calls local Jarvis Safety Gateway (127.0.0.1:3000/api/chat) with Origin + CSRF
- Say "Wake Jarvis" -> activates; speak any task -> executes; "Sleep Jarvis" -> pauses
- Respects D:\\Jarvis\\data\\wake.paused toggle file from the system tray menu
"""

import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import wave

import numpy as np
import sounddevice as sd

SAMPLE_RATE = 16000
BLOCK_SIZE = 1600  # 100 ms frames
RMS_THRESHOLD = float(os.environ.get("JARVIS_WAKE_THRESHOLD", "0.006"))
SILENCE_SEC = 1.0
MIN_SPEECH_SEC = 0.35
MAX_UTTERANCE_SEC = 10.0

UI_BASE = "http://127.0.0.1:3000"
VOICE_BASE = "http://127.0.0.1:3001"
VOICE_TOKEN = os.environ.get("JARVIS_VOICE_TOKEN", "")
PAUSE_FLAG = r"D:\Jarvis\data\wake.paused"
LOG_FILE = r"D:\Jarvis\data\wake.log"

WAKE_RE = re.compile(
    r"\b(?:(?:wake|hey|hi|ok|okay|vig|nick|week|fake|make|take|break|rick|big|eg|egg)\s*,?\s*)?(?:jarvis|jarves|jervis|jarvish|javis|javice|jarvice|jarvys)\b",
    re.IGNORECASE,
)
SLEEP_RE = re.compile(
    r"\b(sleep|stop|rest|good\s*night)\s*,?\s*jarvis\b|\bjarvis\s*,?\s*(sleep|go\s+to\s+sleep|stop\s+listening)\b",
    re.IGNORECASE,
)

mode = "sleeping"
csrf_token = ""
mute_until = 0.0
history = []


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] [wake] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def fetch_csrf():
    global csrf_token
    try:
        req = urllib.request.Request(f"{UI_BASE}/api/session", method="GET")
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            csrf_token = data.get("csrfToken", "")
            return csrf_token
    except Exception as exc:
        log(f"session fetch failed: {exc}")
        return ""


def float_chunks_to_wav(chunks):
    audio = np.concatenate(chunks, axis=0).astype(np.float32)
    audio = np.clip(audio, -1.0, 1.0)
    pcm16 = (audio * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def stt_transcribe(wav_bytes):
    headers = {"Content-Type": "audio/wav"}
    if VOICE_TOKEN:
        headers["X-Jarvis-Voice-Token"] = VOICE_TOKEN
    req = urllib.request.Request(f"{VOICE_BASE}/stt", data=wav_bytes, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return str(data.get("text", "")).strip()


def tts_speak(text):
    global mute_until
    clean = str(text or "").strip()[:500]
    if not clean:
        return
    headers = {"Content-Type": "application/json"}
    if VOICE_TOKEN:
        headers["X-Jarvis-Voice-Token"] = VOICE_TOKEN
    payload = json.dumps({"text": clean}).encode("utf-8")
    try:
        req = urllib.request.Request(f"{VOICE_BASE}/tts", data=payload, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=90) as resp:
            wav_bytes = resp.read()
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            sr = wf.getframerate()
            frames = wf.readframes(wf.getnframes())
        audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32767.0
        duration = len(audio) / float(sr)
        mute_until = time.time() + duration + 0.5
        sd.play(audio, sr)
        sd.wait()
    except Exception as exc:
        log(f"TTS skipped: {exc}")


def send_chat(prompt_text):
    global csrf_token, history
    if not csrf_token:
        fetch_csrf()
    body = json.dumps({"message": prompt_text, "history": history[-6:]}).encode("utf-8")

    for attempt in range(2):
        headers = {
            "Content-Type": "application/json",
            "Origin": UI_BASE,
            "x-jarvis-csrf": csrf_token,
        }
        req = urllib.request.Request(f"{UI_BASE}/api/chat", data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                reply = str(data.get("reply", "")).strip()
                history.append({"role": "user", "content": prompt_text})
                history.append({"role": "assistant", "content": reply})
                history = history[-8:]
                return reply
        except urllib.error.HTTPError as err:
            if err.code == 403 and attempt == 0:
                fetch_csrf()
                continue
            log(f"chat HTTP {err.code}")
            return ""
        except Exception as exc:
            log(f"chat error: {exc}")
            return ""
    return ""


def handle_transcript(raw_text):
    global mode
    clean = str(raw_text or "").strip()
    if not clean or clean in ("[BLANK_AUDIO]", "(blank audio)"):
        return
    log(f"[{mode}] heard: {clean!r}")

    if mode == "sleeping":
        if WAKE_RE.search(clean):
            mode = "awake"
            remainder = WAKE_RE.sub("", clean).strip(" ,.")
            log("State -> AWAKE")
            if len(remainder) > 2:
                reply = send_chat(remainder)
                if reply:
                    tts_speak(reply)
            else:
                tts_speak("Online and listening.")
        return

    # Currently AWAKE
    if SLEEP_RE.search(clean):
        mode = "sleeping"
        log("State -> SLEEPING")
        tts_speak("Going to sleep.")
        return

    reply = send_chat(clean)
    if reply:
        tts_speak(reply)


def main():
    log("Starting headless wake daemon (say 'Wake Jarvis' / 'Sleep Jarvis')...")
    # Wait briefly for local servers to bind on boot
    for _ in range(30):
        try:
            with urllib.request.urlopen(f"{VOICE_BASE}/health", timeout=2):
                break
        except Exception:
            time.sleep(1)

    fetch_csrf()
    recording = False
    chunks = []
    started_at = 0.0
    last_speech_at = 0.0

    with sd.InputStream(samplerate=SAMPLE_RATE, channels=1, dtype="float32", blocksize=BLOCK_SIZE) as stream:
        while True:
            if os.path.exists(PAUSE_FLAG) or time.time() < mute_until:
                recording = False
                chunks = []
                time.sleep(0.2)
                continue

            frame, _ = stream.read(BLOCK_SIZE)
            rms = float(np.sqrt(np.mean(frame ** 2)))
            now = time.time()

            if rms >= RMS_THRESHOLD:
                if not recording:
                    recording = True
                    chunks = []
                    started_at = now
                last_speech_at = now
                chunks.append(frame.copy())
            elif recording:
                chunks.append(frame.copy())
                silent_long = (now - last_speech_at) >= SILENCE_SEC
                too_long = (now - started_at) >= MAX_UTTERANCE_SEC
                if silent_long or too_long:
                    captured = chunks
                    recording = False
                    chunks = []
                    total_sec = (len(captured) * BLOCK_SIZE) / float(SAMPLE_RATE)
                    if total_sec >= MIN_SPEECH_SEC:
                        try:
                            wav_bytes = float_chunks_to_wav(captured)
                            text = stt_transcribe(wav_bytes)
                            handle_transcript(text)
                        except Exception as exc:
                            log(f"pipeline error: {exc}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
