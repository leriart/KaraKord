#!/usr/bin/env python3
"""Servidor HTTP local de Supertonic 3 para el TTS de KaraKord.

Mantiene el modelo cargado y expone POST /synthesize con JSON:
`{text, voice, lang, speed}`. Devuelve audio WAV 16-bit. Un lock serializa
la inferencia porque el modelo no está pensado para requests concurrentes.
"""
from __future__ import annotations

import argparse
import io
import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import numpy as np
import soundfile as sf
from supertonic import TTS


class SupertonicState:
    tts: TTS
    lock: threading.Lock
    styles: dict[str, Any]
    steps: int
    silence_duration: float
    max_chunk_length: int


class Handler(BaseHTTPRequestHandler):
    server_version = "KaraKordSupertonic/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        logging.debug("%s - %s", self.address_string(), format % args)

    def do_GET(self) -> None:
        if self.path == "/health":
            self.send_json(200, {"ok": True})
            return
        self.send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/synthesize":
            self.send_json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > 16_384:
                raise ValueError("body inválido")
            payload = json.loads(self.rfile.read(length))
            text = str(payload.get("text", "")).strip()
            if not text:
                raise ValueError("text vacío")
            voice = str(payload.get("voice", "F1")).strip() or "F1"
            lang = str(payload.get("lang", "es")).strip() or "es"
            speed = float(payload.get("speed", 1.0))
            speed = max(0.7, min(2.0, speed))
            state: SupertonicState = self.server.state  # type: ignore[attr-defined]
            with state.lock:
                style = state.styles.get(voice)
                if style is None:
                    style = state.tts.get_voice_style(voice)
                    state.styles[voice] = style
                started = time.time()
                wav, duration = state.tts.synthesize(
                    text,
                    style,
                    lang=lang,
                    speed=speed,
                    total_steps=state.steps,
                    silence_duration=state.silence_duration,
                    max_chunk_length=state.max_chunk_length,
                )
            samples = np.asarray(wav).reshape(-1)
            buffer = io.BytesIO()
            sf.write(buffer, samples, state.tts.sample_rate, format="WAV", subtype="PCM_16")
            body = buffer.getvalue()
            self.send_response(200)
            self.send_header("content-type", "audio/wav")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            logging.debug(
                "synthesize voice=%s chars=%d audio=%.2fs ms=%d",
                voice,
                len(text),
                float(duration[0]),
                int((time.time() - started) * 1000),
            )
        except Exception as error:  # noqa: BLE001
            logging.warning("synthesize falló: %s", error)
            self.send_json(500, {"error": str(error)[:300]})

    def send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> int:
    parser = argparse.ArgumentParser(description="Supertonic TTS local para KaraKord")
    parser.add_argument("--model", required=True, help="Directorio con onnx/ y voice_styles/")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=2710)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--steps", type=int, default=5)
    parser.add_argument("--silence-duration", type=float, default=0.05)
    parser.add_argument("--max-chunk-length", type=int, default=100)
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()

    logging.basicConfig(
        level=getattr(logging, str(args.log_level).upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    logging.info("Cargando Supertonic: %s", args.model)
    started = time.time()
    tts = TTS(
        model="supertonic-3",
        model_dir=args.model,
        auto_download=False,
        intra_op_num_threads=max(1, args.threads),
    )
    logging.info(
        "Supertonic cargado en %.2fs (voces: %s)",
        time.time() - started,
        ", ".join(tts.voice_style_names),
    )
    server = Server((args.host, args.port), Handler)
    server.state = SupertonicState()  # type: ignore[attr-defined]
    server.state.tts = tts  # type: ignore[attr-defined]
    server.state.lock = threading.Lock()  # type: ignore[attr-defined]
    server.state.styles = {}  # type: ignore[attr-defined]
    server.state.steps = max(1, min(16, args.steps))  # type: ignore[attr-defined]
    server.state.silence_duration = max(0.0, min(1.0, args.silence_duration))  # type: ignore[attr-defined]
    server.state.max_chunk_length = max(20, min(300, args.max_chunk_length))  # type: ignore[attr-defined]
    logging.info(
        "Supertonic escuchando en %s:%s (steps=%d, silence=%.2fs, max_chunk=%d)",
        args.host,
        args.port,
        server.state.steps,
        server.state.silence_duration,
        server.state.max_chunk_length,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logging.info("Cerrando Supertonic")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
