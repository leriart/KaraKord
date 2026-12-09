import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Message } from 'discord.js';
import type { SttService } from '../voice/stt.js';
import { fetchPublicResource, type LinkLookup } from './links.js';

const run = promisify(execFile);

export interface ReferenceDeps {
  stt?: SttService;
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
  /** Resolver DNS inyectable; por defecto usa dns.lookup con todas las IPs. */
  lookup?: LinkLookup;
}

/** Convierte un mensaje citado en contexto legible, transcribiendo audios si hay STT. */
export async function referenceContext(message: Message, deps: ReferenceDeps): Promise<string | undefined> {
  if (!message.reference?.messageId) return undefined;
  let referenced: Message;
  try {
    referenced = await message.fetchReference();
  } catch {
    return undefined;
  }

  const botId = message.client.user?.id;
  const citedIsBot = Boolean(botId && referenced.author.id === botId);
  const citedName = referenced.author.globalName ?? referenced.author.username;
  const lines: string[] = citedIsBot
    ? [`Cita: ${message.author.username} te responde a ti (cita un mensaje tuyo).`]
    : [
        `Cita: ${message.author.username} responde a ${citedName} (${referenced.author.id}). ` +
          `El mensaje va dirigido a ${citedName}, no a ti; si tu nombre aparece, puede ser solo el tema de la pregunta.`,
      ];
  lines.push(
    'Contenido citado de ' + referenced.author.username + ' (' + referenced.author.id + '):',
    referenced.content?.trim() || '[sin texto]',
  );
  lines.push(`ID del mensaje citado: ${referenced.id}. Úsalo con forward_files si te piden reenviar sus archivos.`);

  const attachments = [...referenced.attachments.values()];
  const images = attachments.filter((attachment) =>
    (attachment.contentType ?? '').startsWith('image/'),
  );
  if (images.length > 0) {
    lines.push(`[Cita con ${images.length} imagen(es) adjunta(s)]`);
  }
  const stickers = [...referenced.stickers.values()];
  if (stickers.length > 0) {
    lines.push('[Sticker citado: ' + stickers.map((sticker) => sticker.name).join(', ') + ']');
  }
  for (const attachment of attachments.slice(0, 2)) {
    const looksAudio =
      (attachment.contentType ?? '').startsWith('audio/') ||
      /\.(ogg|mp3|wav|m4a|opus)$/i.test(attachment.name ?? '');
    if (!looksAudio) continue;
    const transcript = await transcribeAttachment(attachment.url, attachment.name ?? 'audio.ogg', deps);
    lines.push(
      transcript
        ? '[Nota de voz de ' + referenced.author.username + ']: ' + transcript
        : '[Nota de voz de ' + referenced.author.username + ', sin transcripción disponible]',
    );
  }

  return lines.join('\n');
}

export async function transcribeAttachment(
  url: string,
  name: string,
  deps: ReferenceDeps,
): Promise<string | undefined> {
  if (!deps.stt?.enabled) return undefined;
  let dir: string | undefined;
  try {
    // El audio citado tambien pasa por la politica SSRF: HTTPS, DNS publico,
    // redirecciones revalidadas, timeout y limite de bytes.
    const loaded = await fetchPublicResource(url, {
      fetchImpl: deps.fetchImpl,
      lookup: deps.lookup,
      timeoutMs: 20_000,
      maxBytes: 20 * 1024 * 1024,
      protocols: ['https:'],
      headers: { accept: 'audio/*' },
    });
    if (!loaded.ok || !loaded.body) return undefined;
    const buffer = Buffer.from(loaded.body);
    if (buffer.length > 20 * 1024 * 1024) return undefined;

    dir = await mkdtemp(join(tmpdir(), 'karakord-ref-'));
    const input = join(dir, name.replace(/[^a-zA-Z0-9._-]/g, '_'));
    const wav = join(dir, 'audio.wav');
    await writeFile(input, buffer);
    await run(deps.ffmpeg ?? 'ffmpeg', ['-y', '-i', input, '-ac', '1', '-ar', '16000', wav], {
      timeout: 30_000,
    });
    const result = await deps.stt.transcribe(wav);
    return result.text.trim() || undefined;
  } catch {
    return undefined;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
