#!/usr/bin/env python3
"""Servidor TCP mínimo de Vosk para el STT en streaming de Asistente.

Protocolo:
- el cliente manda PCM 16 kHz mono s16le por TCP;
- el servidor responde líneas JSON `{"type":"partial"|"final"|"done", ...}`;
- al cerrar el cliente se emite el resultado final y `done`.

No usa WebSocket ni frameworks: una conexión TCP = un hablante/utterance.
"""
from __future__ import annotations

import argparse
import json
import logging
import socket
import socketserver
import sys
from typing import Any

from vosk import KaldiRecognizer, Model, SetLogLevel


class VoskState:
    model: Model
    sample_rate: int


class VoskHandler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        state: VoskState = self.server.state  # type: ignore[attr-defined]
        recognizer = KaldiRecognizer(state.model, state.sample_rate)
        recognizer.SetWords(True)
        self.request.settimeout(60)
        try:
            while True:
                data = self.request.recv(8192)
                if not data:
                    break
                if recognizer.AcceptWaveform(data):
                    result = json.loads(recognizer.Result())
                    self.send(
                        {
                            "type": "final",
                            "text": result.get("text", ""),
                            "words": result.get("result", []),
                        }
                    )
                else:
                    partial = json.loads(recognizer.PartialResult()).get("partial", "")
                    if partial:
                        self.send({"type": "partial", "text": partial})
        except (socket.timeout, ConnectionResetError, BrokenPipeError, OSError):
            pass
        finally:
            try:
                result = json.loads(recognizer.FinalResult())
                self.send(
                    {
                        "type": "final",
                        "text": result.get("text", ""),
                        "words": result.get("result", []),
                    }
                )
                self.send({"type": "done"})
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

    def send(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        self.request.sendall(line.encode("utf-8"))


class VoskServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> int:
    parser = argparse.ArgumentParser(description="Vosk streaming STT para Asistente")
    parser.add_argument("--model", required=True, help="Ruta al modelo Vosk")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=2700)
    parser.add_argument("--sample-rate", type=int, default=16000)
    parser.add_argument("--log-level", default="INFO")
    args = parser.parse_args()

    logging.basicConfig(
        level=getattr(logging, str(args.log_level).upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(message)s",
    )
    SetLogLevel(-1)
    logging.info("Cargando modelo Vosk: %s", args.model)
    model = Model(args.model)
    server = VoskServer((args.host, args.port), VoskHandler)
    server.state = VoskState()  # type: ignore[attr-defined]
    server.state.model = model  # type: ignore[attr-defined]
    server.state.sample_rate = args.sample_rate  # type: ignore[attr-defined]
    logging.info("Vosk escuchando en %s:%s (%s Hz)", args.host, args.port, args.sample_rate)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logging.info("Cerrando Vosk")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
