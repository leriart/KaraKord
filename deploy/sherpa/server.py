#!/usr/bin/env python3
"""Servidor TCP de STT en streaming con Sherpa-ONNX.

Habla el mismo protocolo que el servidor Vosk de KaraKord:
- el cliente manda PCM 16 kHz mono s16le por TCP;
- el servidor responde líneas JSON partial/final/done.

Cada conexión usa un OnlineStream independiente. El reconocedor se comparte
con un lock porque el modelo es liviano y así no se carga una copia por hablante.
"""
from __future__ import annotations

import argparse
import json
import logging
import socket
import socketserver
import sys
import threading
import time
from typing import Any

import numpy as np
import sherpa_onnx


class SherpaState:
    recognizer: sherpa_onnx.OnlineRecognizer
    lock: threading.Lock
    sample_rate: int


class SherpaHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        state: SherpaState = self.server.state  # type: ignore[attr-defined]
        self.request.settimeout(60)

        # Header opcional antes del PCM:
        # {"type":"config","hotwords":"Nombre Apodo"} + "\n"
        first = self.request.recv(8192)
        if not first:
            return
        hotwords = ""
        pending = first
        if first.lstrip().startswith(b"{"):
            buffer = first
            while b"\n" not in buffer and len(buffer) < 8192:
                chunk = self.request.recv(8192)
                if not chunk:
                    break
                buffer += chunk
            line, separator, rest = buffer.partition(b"\n")
            try:
                config = json.loads(line)
                hotwords = str(config.get("hotwords", "")).strip()
                pending = rest if separator else b""
            except (json.JSONDecodeError, UnicodeDecodeError):
                pending = buffer

        stream = state.recognizer.create_stream(hotwords=hotwords or None)
        last_partial = ""
        pcm_remainder = b""

        def feed(data: bytes) -> None:
            nonlocal last_partial, pcm_remainder
            if not data:
                return
            # TCP puede partir un int16 en dos paquetes (o dejar el header y
            # el audio en el mismo recv). Mantenemos el byte impar pendiente.
            payload = pcm_remainder + data
            if len(payload) % 2:
                pcm_remainder = payload[-1:]
                payload = payload[:-1]
            else:
                pcm_remainder = b""
            if not payload:
                return
            samples = np.frombuffer(payload, dtype=np.int16).astype(np.float32) / 32768.0
            stream.accept_waveform(state.sample_rate, samples)
            with state.lock:
                while state.recognizer.is_ready(stream):
                    state.recognizer.decode_stream(stream)
                text = state.recognizer.get_result(stream)
            if text != last_partial:
                last_partial = text
                if text.strip():
                    self.send({"type": "partial", "text": text})

        try:
            while True:
                if pending:
                    feed(pending)
                    pending = b""
                data = self.request.recv(8192)
                if not data:
                    break
                pending = data
        except (socket.timeout, ConnectionResetError, BrokenPipeError, OSError):
            pass
        finally:
            # Un poco de silencio final permite cerrar la última palabra.
            tail = np.zeros(int(state.sample_rate * 0.6), dtype=np.float32)
            stream.accept_waveform(state.sample_rate, tail)
            with state.lock:
                while state.recognizer.is_ready(stream):
                    state.recognizer.decode_stream(stream)
                text = state.recognizer.get_result(stream)
            try:
                self.send(
                    {
                        "type": "final",
                        "text": text.strip(),
                        "confidence": 0.95,
                    }
                )
                self.send({"type": "done"})
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

    def send(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        self.request.sendall(line.encode("utf-8"))


class SherpaServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> int:
    parser = argparse.ArgumentParser(description="Sherpa-ONNX streaming STT para KaraKord")
    parser.add_argument("--model", required=True, help="Directorio del modelo Sherpa")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=2700)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--sample-rate", type=int, default=16000)
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()

    logging.basicConfig(
        level=getattr(logging, str(args.log_level).upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    model = args.model.rstrip("/")
    logging.info("Cargando modelo Sherpa: %s", model)
    started = time.time()
    recognizer = sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=f"{model}/tokens.txt",
        encoder=f"{model}/encoder.onnx",
        decoder=f"{model}/decoder.onnx",
        joiner=f"{model}/joiner.onnx",
        num_threads=max(1, args.threads),
        sample_rate=args.sample_rate,
        feature_dim=80,
        enable_endpoint_detection=False,
        decoding_method="modified_beam_search",
        max_active_paths=4,
    )
    logging.info("Modelo cargado en %.2f s", time.time() - started)

    server = SherpaServer((args.host, args.port), SherpaHandler)
    server.state = SherpaState()  # type: ignore[attr-defined]
    server.state.recognizer = recognizer  # type: ignore[attr-defined]
    server.state.lock = threading.Lock()  # type: ignore[attr-defined]
    server.state.sample_rate = args.sample_rate  # type: ignore[attr-defined]
    logging.info("Sherpa escuchando en %s:%s (%s Hz)", args.host, args.port, args.sample_rate)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logging.info("Cerrando Sherpa")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
