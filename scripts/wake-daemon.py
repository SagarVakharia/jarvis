"""
Jarvis v3.3 Headless Background Wake Daemon (openWakeWord + Whisper tiny.en)
- Zero Chrome / zero clicks required after Windows login
- While SLEEPING: runs ONLY tiny openWakeWord "hey_jarvis" ONNX (~1.3 MB) — ignores TV/music/chatter
- On "Hey Jarvis" (score >= 0.45): wakes up, speaks "Online and listening.", listens for commands
- While AWAKE: runs energy-gated Whisper tiny.en STT, executes via 127.0.0.1:3000/api/chat, speaks reply
- Say "Sleep Jarvis" (or 45s idle) -> returns to SLEEPING (openWakeWord only)
- Respects D:\\Jarvis\\data\\wake.paused toggle file from the system tray menu
"""

import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import wave

import numpy as np
import sounddevice as sd
from openwakeword.model import Model as WakeModel

SAMPLE_RATE = 16000
BLOCK_SIZE = 1280  # 80 ms frames (required by openWakeWord)
WAKE_SCORE_THRESHOLD = float(os.environ.get("JARVIS_WAKE_SCORE", "0.45"))
RMS_THRESHOLD = float(os.environ.get("JARVIS_WAKE_THRESHOLD", "0.010"))
SILENCE_SEC = 1.1
MIN_SPEECH_SEC = 0.4
MAX_UTTERANCE_SEC = 10.0
AUTO_SLEEP_IDLE_SEC = 45.0

UI_BASE = "http://127.0.0.1:3000"
VOICE_BASE = "http://127.0.0.1:3001"
VOICE_TOKEN = os.environ.get("JARVIS_VOICE_TOKEN", "")
PAUSE_FLAG = r"D:\Jarvis\data\wake.paused"
LOG_FILE = r"D:\Jarvis\data\wake.log"

SLEEP_RE = re.compile(
    r"\b(sleep|stop|rest|good\s*night)\s*,?\s*(?:jarvis|javis|jarves|jervis)\b|\b(?:jarvis|javis|jarves|jervis)\s*,?\s*(sleep|go\s+to\s+sleep|stop\s+listening)\b",
    re.IGNORECASE,
)
NOISE_RE = re.compile(r"^\s*([(\[>].*[)\]]?|>>\s*\[?inaudible\]?)\s*$", re.IGNORECASE)

BOOKMARKS_FILE = r"D:\Jarvis\data\bookmarks.json"
APPS_FILE = r"D:\Jarvis\data\apps.json"
APP_INDEX_FILE = r"D:\Jarvis\data\app_index.json"
CHROME_EXE = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
DOMAIN_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+(?:/[^\s]*)?$", re.IGNORECASE)
RISKY_EXT_RE = re.compile(r"\.(exe|msi|bat|cmd|ps1|vbs|scr|hta|jar)(\?|$)", re.IGNORECASE)


def _load_json(path):
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return {}


def try_fast_command(clean_text):
    """Instant zero-LLM execution (<0.2s) for clear open/search voice commands."""
    t = clean_text.lower().strip(" .?!,")
    # Strip polite prefixes
    t = re.sub(r"^(?:can you|could you|please|would you|hey jarvis|jarvis)\s+", "", t).strip()
    t = re.sub(r"\s+(?:for me|please|right now|on (?:google )?chrome|in (?:google )?chrome)$", "", t).strip()

    # Search command
    m_search = re.match(r"^(?:search(?: google)? for|google)\s+(.+)$", t)
    if m_search:
        query = m_search.group(1).strip()
        url = f"https://www.google.com/search?q={urllib.parse.quote_plus(query)}"
        exe = CHROME_EXE if os.path.isfile(CHROME_EXE) else r"C:\Windows\explorer.exe"
        args = [exe, "--profile-directory=Default", url] if exe == CHROME_EXE else [exe, url]
        subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return f"Searching Google for {query}."

    # Open app or bookmark
    m_open = re.match(r"^(?:open|launch|start)\s+(?:my\s+|the\s+)?(.+)$", t)
    if not m_open:
        return None
    target = m_open.group(1).strip()

    # Special case: Chrome itself
    if target in ("chrome", "google chrome", "browser"):
        if os.path.isfile(CHROME_EXE):
            subprocess.Popen([CHROME_EXE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return "Opening Google Chrome."

    # Check bookmarks first
    bookmarks = _load_json(BOOKMARKS_FILE)
    norm = re.sub(r"[^a-z0-9]+", "_", target).strip("_")
    if norm in bookmarks:
        bm = bookmarks[norm]
        url = bm["url"]
        profile = bm.get("profile", "Default")
        if os.path.isfile(CHROME_EXE):
            subprocess.Popen([CHROME_EXE, f"--profile-directory={profile}", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            subprocess.Popen([r"C:\Windows\explorer.exe", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return f"Opening {target}."

    # Check trusted apps
    apps = _load_json(APPS_FILE)
    if norm in apps:
        app = apps[norm]
        if app.get("type") == "uri":
            subprocess.Popen([r"C:\Windows\explorer.exe", app["target"]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return f"Opening {target}."
        if app.get("type") == "exe" and os.path.isfile(app.get("target", "")):
            subprocess.Popen([app["target"]] + app.get("args", []), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return f"Opening {target}."

    # Universal fallback 1: ANY installed Windows app in app_index.json (exact then substring)
    app_index = _load_json(APP_INDEX_FILE)
    if isinstance(app_index, list):
        match = next((a for a in app_index if a.get("key") == norm or str(a.get("name", "")).lower() == target), None)
        if not match:
            match = next((a for a in app_index if norm and (norm in str(a.get("key", "")) or target in str(a.get("name", "")).lower())), None)
        if match and match.get("appId"):
            subprocess.Popen([r"C:\Windows\explorer.exe", f"shell:AppsFolder\\{match['appId']}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return f"Opening {match.get('name', target)}."

    # Universal fallback 2: ANY safe spoken public HTTPS domain (e.g. "open amazon.in")
    domain_candidate = target.replace(" ", "")
    if DOMAIN_RE.match(domain_candidate) and not RISKY_EXT_RE.search(domain_candidate):
        host = domain_candidate.split("/")[0].lower()
        if host not in ("localhost", "127.0.0.1") and not re.match(r"^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)", host):
            url = f"https://{domain_candidate}"
            if os.path.isfile(CHROME_EXE):
                subprocess.Popen([CHROME_EXE, "--profile-directory=Default", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                subprocess.Popen([r"C:\Windows\explorer.exe", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return f"Opening {host}."

    return None

mode = "sleeping"
awake_last_activity = 0.0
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
        mute_until = time.time() + duration + 0.6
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


def main():
    global mode, awake_last_activity
    log("Loading openWakeWord 'hey_jarvis' ONNX model...")
    oww = WakeModel(wakeword_models=["hey_jarvis"], inference_framework="onnx")
    log(f"openWakeWord ready (score>={WAKE_SCORE_THRESHOLD}). Say 'Hey Jarvis' to wake.")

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
                time.sleep(0.15)
                continue

            frame, _ = stream.read(BLOCK_SIZE)
            now = time.time()

            if mode == "sleeping":
                # Feed int16 PCM frame directly to openWakeWord (zero Whisper calls!)
                pcm16 = (np.clip(frame[:, 0], -1.0, 1.0) * 32767.0).astype(np.int16)
                preds = oww.predict(pcm16)
                score = max(preds.values()) if preds else 0.0
                if score >= WAKE_SCORE_THRESHOLD:
                    log(f"WAKE WORD TRIGGERED (score={score:.2f}) -> AWAKE")
                    oww.reset()
                    mode = "awake"
                    awake_last_activity = now
                    recording = False
                    chunks = []
                    tts_speak("Online and listening.")
                continue

            # Auto-sleep if idle while AWAKE
            if not recording and (now - awake_last_activity) >= AUTO_SLEEP_IDLE_SEC:
                log("Idle timeout -> SLEEPING")
                mode = "sleeping"
                oww.reset()
                continue

            rms = float(np.sqrt(np.mean(frame ** 2)))
            if rms >= RMS_THRESHOLD:
                if not recording:
                    recording = True
                    chunks = []
                    started_at = now
                last_speech_at = now
                awake_last_activity = now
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
                            clean = str(text or "").strip()
                            if not clean or clean in ("[BLANK_AUDIO]", "(blank audio)") or NOISE_RE.match(clean):
                                continue
                            log(f"[awake] heard: {clean!r}")
                            if SLEEP_RE.search(clean):
                                mode = "sleeping"
                                oww.reset()
                                log("State -> SLEEPING")
                                tts_speak("Going to sleep.")
                            else:
                                fast_reply = try_fast_command(clean)
                                if fast_reply:
                                    log(f"[fast] {fast_reply}")
                                    awake_last_activity = time.time()
                                    tts_speak(fast_reply)
                                else:
                                    reply = send_chat(clean)
                                    awake_last_activity = time.time()
                                    if reply:
                                        tts_speak(reply)
                        except Exception as exc:
                            log(f"pipeline error: {exc}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(0)
