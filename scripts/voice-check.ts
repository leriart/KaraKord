import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.js';

/**
 * Diagnostico del stack de voz open source.
 *
 * Comprueba binarios y modelos locales (Piper, whisper.cpp, ffmpeg) sin hacer
 * red ni descargar nada. Pensado para VPS donde la voz corre en local.
 */

const execFileAsync = promisify(execFile);

interface Check {
  label: string;
  ok: boolean;
  detail: string;
  required?: boolean;
}

async function binaryExists(bin: string): Promise<boolean> {
  for (const args of [['--version'], ['--help'], ['-h']]) {
    try {
      await execFileAsync(bin, args, { timeout: 5_000 });
      return true;
    } catch (error) {
      // Un binario que existe pero devuelve codigo != 0 sigue siendo valido.
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'number') return true;
    }
  }
  return false;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const voiceEnabled = config.voice.enabled;
  const checks: Check[] = [];

  checks.push({
    label: 'KARAKORD_VOICE_ENABLED',
    ok: voiceEnabled,
    detail: voiceEnabled ? 'true' : 'false (la voz está apagada)',
  });
  checks.push({
    label: 'Proveedor TTS',
    ok: config.tts.provider !== 'none',
    detail: config.tts.provider,
    required: voiceEnabled,
  });
  checks.push({
    label: 'Proveedor STT',
    ok: config.stt.provider !== 'none',
    detail: config.stt.provider,
    required: voiceEnabled,
  });

  const ffmpeg = await binaryExists(config.voice.ffmpeg);
  checks.push({
    label: 'ffmpeg',
    ok: ffmpeg,
    detail: config.voice.ffmpeg,
    required: voiceEnabled,
  });
  const ffprobe = await binaryExists(config.tts.ffprobe);
  checks.push({
    label: 'ffprobe',
    ok: ffprobe,
    detail: config.tts.ffprobe,
    required: voiceEnabled,
  });

  if (
    config.tts.provider === 'http' ||
    config.tts.provider === 'openai' ||
    config.tts.provider === 'abacus'
  ) {
    checks.push({
      label: 'TTS HTTP URL',
      ok: Boolean(config.tts.httpUrl),
      detail: config.tts.httpUrl ?? 'falta KARAKORD_TTS_HTTP_URL',
      required: voiceEnabled,
    });
    checks.push({
      label: 'TTS HTTP modelo',
      ok: Boolean(config.tts.httpModel),
      detail: config.tts.httpModel,
      required: voiceEnabled,
    });
    checks.push({
      label: 'TTS HTTP voz',
      ok: Boolean(config.tts.voice),
      detail: config.tts.voice,
      required: voiceEnabled,
    });
    if (config.tts.provider === 'abacus') {
      checks.push({
        label: 'TTS Abacus API key',
        ok: Boolean(config.tts.httpToken),
        detail: config.tts.httpToken ? 'configurada' : 'falta KARAKORD_TTS_HTTP_TOKEN',
        required: voiceEnabled,
      });
    }
  }
  if (config.tts.provider === 'elevenlabs') {
    checks.push({
      label: 'ElevenLabs API key',
      ok: Boolean(config.tts.elevenLabsApiKey),
      detail: config.tts.elevenLabsApiKey ? 'configurada' : 'falta la API key',
      required: voiceEnabled,
    });
  }
  if (config.stt.provider === 'http' || config.stt.provider === 'abacus') {
    checks.push({
      label: 'STT HTTP URL',
      ok: Boolean(config.stt.httpUrl),
      detail: config.stt.httpUrl ?? 'falta KARAKORD_STT_HTTP_URL',
      required: voiceEnabled,
    });
    checks.push({
      label: 'STT HTTP modelo',
      ok: Boolean(config.stt.httpModel),
      detail: config.stt.httpModel,
      required: voiceEnabled,
    });
    if (config.stt.provider === 'abacus') {
      checks.push({
        label: 'STT Abacus API key',
        ok: Boolean(config.stt.httpToken),
        detail: config.stt.httpToken ? 'configurada' : 'falta KARAKORD_STT_HTTP_TOKEN',
        required: voiceEnabled,
      });
    }
  }

  if (config.tts.provider === 'supertonic') {
    const url = config.tts.supertonicUrl ?? 'http://127.0.0.1:2710';
    let ok = false;
    try {
      const response = await fetch(`${url.replace(/\/+$/, '')}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      ok = response.ok;
    } catch {
      ok = false;
    }
    checks.push({
      label: 'Supertonic TTS local',
      ok,
      detail: url,
      required: voiceEnabled,
    });
  }

  if (config.tts.provider === 'piper') {
    const bin = await binaryExists(config.tts.piperBin);
    checks.push({
      label: 'Piper (TTS open source)',
      ok: bin,
      detail: config.tts.piperBin,
      required: voiceEnabled,
    });
    const model = config.tts.piperModel ?? '';
    const modelOk = model ? await pathExists(model) : false;
    checks.push({
      label: 'Modelo Piper',
      ok: modelOk,
      detail: model || 'falta KARAKORD_TTS_PIPER_MODEL',
      required: voiceEnabled,
    });
    if (model) {
      const modelConfig = await pathExists(`${model}.json`);
      checks.push({
        label: 'Configuración Piper (.onnx.json)',
        ok: modelConfig,
        detail: `${model}.json`,
        required: voiceEnabled,
      });
    }
  }

  if (config.stt.provider === 'whisper') {
    const bin = await binaryExists(config.stt.whisperBin);
    checks.push({
      label: 'whisper.cpp (STT open source)',
      ok: bin,
      detail: config.stt.whisperBin,
      required: voiceEnabled,
    });
    const model = config.stt.whisperModel ?? '';
    const modelOk = model ? await pathExists(model) : false;
    checks.push({
      label: 'Modelo whisper.cpp',
      ok: modelOk,
      detail: model || 'falta KARAKORD_STT_WHISPER_MODEL',
      required: voiceEnabled,
    });
    checks.push({
      label: 'Idioma STT',
      ok: Boolean(config.stt.language),
      detail: config.stt.language,
      required: voiceEnabled,
    });
  }

  const voiceDir = await pathExists('./data/voice');
  checks.push({
    label: 'Directorio data/voice',
    ok: voiceDir,
    detail: voiceDir ? 'existe' : 'se crea al usarlo; puedes crearlo con mkdir -p data/voice',
  });
  const musicDir = await pathExists('./data/music');
  checks.push({
    label: 'Directorio data/music (música local)',
    ok: musicDir,
    detail: musicDir ? 'existe' : 'opcional; crea data/music y copia pistas con derechos',
  });

  let failed = 0;
  for (const check of checks) {
    const status = check.ok ? 'OK   ' : check.required ? 'FALTA' : 'AVISO';
    console.log(`${status}  ${check.label}: ${check.detail}`);
    if (!check.ok && check.required) failed += 1;
  }

  if (failed > 0) {
    console.error(`\n${failed} comprobación(es) obligatoria(s) fallaron.`);
    console.error('Revisa docs/VOZ.md para instalar Piper, whisper.cpp y ffmpeg.');
    process.exitCode = 1;
    return;
  }
  if (!voiceEnabled) {
    console.log('\nLa voz está apagada. Actívala con KARAKORD_VOICE_ENABLED=true.');
    return;
  }
  console.log('\nVoz open source lista para hablar y escuchar.');
}

void main();
