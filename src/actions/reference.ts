import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Message } from 'discord.js';
import type { SttService } from '../voice/stt.js';

const run = promisify(execFile);

export interface ReferenceDeps {
  stt?: SttService;
  ffmpeg?: string;
  fetchImpl?: typeof fetch;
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

  const lines: string[] = [
    'Mensaje citado de ' + referenced.author.username + ' (' + referenced.author.id + '):',
    referenced.content?.trim() || '[sin texto]',
  ];

  const attachments = [...referenced.attachments.values()];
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
    const response = await (deps.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return undefined;
    const buffer = Buffer.from(await response.arrayBuffer());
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
