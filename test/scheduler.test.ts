import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from 'discord.js';
import { logger } from '../src/logger.js';
import { Metrics } from '../src/observability/metrics.js';
import { JobsRepo } from '../src/scheduler/jobs.js';
import { Scheduler } from '../src/scheduler/scheduler.js';
import { ReminderService } from '../src/scheduler/reminders.js';
import { parseWhen, TimeParseError, zonedParts } from '../src/scheduler/time.js';
import { nextDailyAt, scheduleDailyAdaptive } from '../src/scheduler/recurring.js';
import { parseActivity, PresenceService } from '../src/scheduler/presence.js';
import { cancelJob } from '../src/dashboard/operations.js';
import { createTestEnv, type TestEnv } from './helpers/env.js';
import { createFakeMessage } from './helpers/fakeDiscord.js';

let env: TestEnv;
afterEach(() => env?.cleanup());

describe('parseWhen', () => {
  const now = new Date('2026-12-03T18:00:00Z');

  it('parsea duraciones relativas', () => {
    expect(parseWhen('en 10 minutos', now, 'UTC').at).toBe(now.getTime() + 600_000);
    expect(parseWhen('en 2 horas', now, 'UTC').at).toBe(now.getTime() + 7_200_000);
    expect(parseWhen('en media hora', now, 'UTC').at).toBe(now.getTime() + 1_800_000);
    expect(parseWhen('en 1 dia', now, 'UTC').at).toBe(now.getTime() + 86_400_000);
    expect(parseWhen('al rato', now, 'UTC').at).toBe(now.getTime() + 90 * 60_000);
    expect(parseWhen('luego', now, 'UTC').at).toBe(now.getTime() + 2 * 3_600_000);
    expect(parseWhen('2026-12-09 10:00:00', now, 'UTC').at).toBe(Date.parse('2026-12-09T10:00:00Z'));
  });

  it('parsea mañana y hoy', () => {
    expect(parseWhen('mañana a las 9', now, 'UTC').at).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(parseWhen('hoy a las 19:30', now, 'UTC').at).toBe(Date.parse('2026-12-03T19:30:00Z'));
    expect(() => parseWhen('hoy a las 17:00', now, 'UTC')).toThrow(TimeParseError);
  });

  it('entiende partes del día naturales', () => {
    expect(parseWhen('mañana por la tarde', now, 'UTC').at).toBe(
      Date.parse('2026-12-04T15:00:00Z'),
    );
    expect(parseWhen('mañana en la mañana', now, 'UTC').at).toBe(
      Date.parse('2026-12-04T10:00:00Z'),
    );
    expect(parseWhen('hoy por la noche', now, 'UTC').at).toBe(
      Date.parse('2026-12-03T21:00:00Z'),
    );
    expect(parseWhen('esta noche', now, 'UTC').at).toBe(
      Date.parse('2026-12-03T21:00:00Z'),
    );
    expect(() => parseWhen('esta tarde', now, 'UTC')).toThrow(TimeParseError);
  });

  it('parsea horas y dias de la semana', () => {
    expect(parseWhen('a las 20:00', now, 'UTC').at).toBe(Date.parse('2026-12-03T20:00:00Z'));
    expect(parseWhen('a las 9', now, 'UTC').at).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(parseWhen('el lunes a las 8', now, 'UTC').at).toBe(Date.parse('2026-12-07T08:00:00Z'));
  });

  it('parsea fechas absolutas', () => {
    expect(parseWhen('2026-12-04 09:00', now, 'UTC').at).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(parseWhen('2026-12-04T09:00:00Z', now, 'UTC').at).toBe(Date.parse('2026-12-04T09:00:00Z'));
    expect(parseWhen('12/12 09:00', now, 'UTC').at).toBe(Date.parse('2026-12-12T09:00:00Z'));
  });

  it('rechaza fechas invalidas o pasadas', () => {
    expect(() => parseWhen('el martes pasado', now, 'UTC')).toThrow(TimeParseError);
    expect(() => parseWhen('', now, 'UTC')).toThrow(TimeParseError);
    expect(() => parseWhen('2020-01-01T09:00:00Z', now, 'UTC')).toThrow(TimeParseError);
    expect(() => parseWhen('31/02 09:00', now, 'UTC')).toThrow(TimeParseError);
    expect(() => parseWhen('12/12 99:99', now, 'UTC')).toThrow(TimeParseError);
  });

  it('respeta zonas horarias', () => {
    const parts = zonedParts(new Date('2026-12-04T02:00:00Z'), 'America/Mexico_City');
    expect(parts.day).toBe(3);
    const at = parseWhen('mañana a las 9', new Date('2026-12-03T18:00:00Z'), 'America/Mexico_City');
    const target = zonedParts(new Date(at.at), 'America/Mexico_City');
    expect(target.hour).toBe(9);
  });

  it('parsea pasado mañana en la zona local', () => {
    expect(parseWhen('pasado mañana a las 9', now, 'UTC').at).toBe(
      Date.parse('2026-12-05T09:00:00Z'),
    );
    expect(parseWhen('pasado mañana', now, 'UTC').at).toBe(Date.parse('2026-12-05T09:00:00Z'));
    // 3 de diciembre, 20:00 en Ciudad de México.
    const mexico = new Date('2026-12-04T02:00:00Z');
    expect(parseWhen('pasado mañana a las 9', mexico, 'America/Mexico_City').at).toBe(
      Date.parse('2026-12-05T15:00:00Z'),
    );
  });

  it('respeta el inicio del horario de verano', () => {
    // 7 de marzo de 2026, 23:30 EST: el día siguiente dura 23 horas.
    const beforeSpring = new Date('2026-03-08T04:30:00Z');
    expect(parseWhen('mañana a las 9', beforeSpring, 'America/New_York').at).toBe(
      Date.parse('2026-03-08T13:00:00Z'), // 8 de marzo, 09:00 EDT
    );
    expect(parseWhen('pasado mañana a las 9', beforeSpring, 'America/New_York').at).toBe(
      Date.parse('2026-03-09T13:00:00Z'),
    );
    expect(parseWhen('a las 9', beforeSpring, 'America/New_York').at).toBe(
      Date.parse('2026-03-08T13:00:00Z'),
    );
    expect(parseWhen('el lunes a las 8', beforeSpring, 'America/New_York').at).toBe(
      Date.parse('2026-03-09T12:00:00Z'), // lunes 9, 08:00 EDT
    );
  });

  it('respeta el fin del horario de verano', () => {
    // 1 de noviembre de 2026, 00:30 EDT: el día dura 25 horas.
    const beforeFall = new Date('2026-11-01T04:30:00Z');
    expect(parseWhen('a las 9', beforeFall, 'America/New_York').at).toBe(
      Date.parse('2026-11-01T14:00:00Z'), // 09:00 EST
    );
    expect(parseWhen('mañana a las 9', beforeFall, 'America/New_York').at).toBe(
      Date.parse('2026-11-02T14:00:00Z'),
    );
  });

  it('calcula la siguiente ejecucion diaria', () => {
    const at = nextDailyAt(4, 'UTC', new Date('2026-12-03T18:00:00Z'));
    expect(new Date(at).toISOString()).toBe('2026-12-04T04:00:00.000Z');
  });
});

describe('JobsRepo y Scheduler', () => {
  it('programa, reclama, completa y reintenta jobs', () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const job = jobs.add({ type: 'test', runAt: Date.now() + 50, payload: { x: 1 }, key: 'k1' });
    expect(jobs.due(Date.now())).toHaveLength(0);
    expect(jobs.due(Date.now() + 100)).toHaveLength(1);
    const claimed = jobs.claim(job.id);
    expect(claimed?.status).toBe('running');
    expect(jobs.claim(job.id)).toBeNull();
    jobs.complete(job.id);
    expect(jobs.get(job.id)?.status).toBe('done');
    expect(jobs.add({ type: 'test2', runAt: Date.now(), payload: { key: 'x' } }).payload.key).toBe('x');
  });

  it('reintenta y termina en failed tras maxAttempts', () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const job = jobs.add({ type: 'test', runAt: Date.now(), payload: {} });
    jobs.claim(job.id);
    jobs.fail(job.id, 'boom', { maxAttempts: 2, retryAt: Date.now() - 1 });
    expect(jobs.get(job.id)?.status).toBe('pending');
    const again = jobs.claim(job.id);
    expect(again?.status).toBe('running');
    jobs.fail(job.id, 'boom', { maxAttempts: 2 });
    expect(jobs.get(job.id)?.status).toBe('failed');
  });

  it('reemplaza un job pendiente con la misma key', () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const first = jobs.add({ type: 'test', runAt: 1_000, payload: { a: 1 }, key: 'same' });
    const second = jobs.add({ type: 'test', runAt: 2_000, payload: { a: 2 }, key: 'same' });
    expect(second.id).toBe(first.id);
    expect(second.runAt).toBe(2_000);
    expect(jobs.list({ status: 'pending' })).toHaveLength(1);
  });

  it('permite volver a programar una clave después de completarla', () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const first = jobs.add({ type: 'test', runAt: Date.now(), payload: {}, key: 'repeat' });
    jobs.claim(first.id);
    jobs.complete(first.id);
    const second = jobs.add({ type: 'test', runAt: Date.now() + 1_000, payload: {}, key: 'repeat' });
    expect(second).not.toBeNull();
    expect(second.id).not.toBe(first.id);
    expect(jobs.list({ status: 'pending' })).toHaveLength(1);
  });

  it('ejecuta handlers y marca fallos', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const metrics = new Metrics();
    const scheduler = new Scheduler(jobs, logger, metrics, { pollMs: 10_000 });
    let ran = false;
    scheduler.register('ok', async () => {
      ran = true;
    });
    jobs.add({ type: 'ok', runAt: Date.now() - 1, payload: {} });
    const bad = jobs.add({ type: 'missing', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    await scheduler.drain();
    expect(ran).toBe(true);
    expect(jobs.get(bad.id)?.status).toBe('failed');
    await scheduler.stop();
  });

  it('no bloquea la cola con un job lento', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), {
      pollMs: 10_000,
      maxInFlight: 2,
    });
    let slowDone = false;
    let fastDone = false;
    scheduler.register('slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      slowDone = true;
    });
    scheduler.register('fast', async () => {
      fastDone = true;
    });
    jobs.add({ type: 'slow', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    // El job lento ya está en vuelo; el siguiente tick debe arrancar el rápido
    // sin esperar a que termine el lento.
    jobs.add({ type: 'fast', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    await scheduler.drain();
    expect(slowDone).toBe(true);
    expect(fastDone).toBe(true);
    await scheduler.stop();
  });

  it('aborta y espera a los handlers cooperativos al detenerse', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), { pollMs: 10_000 });
    let aborted = false;
    scheduler.register('cooperative', async (_job, signal) => {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 5_000);
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            aborted = true;
            reject(signal.reason instanceof Error ? signal.reason : new Error('abortado'));
          },
          { once: true },
        );
      });
    });
    const job = jobs.add({ type: 'cooperative', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    const started = Date.now();
    const result = await scheduler.stop({ timeoutMs: 2_000 });
    expect(result).toEqual({ forced: false, remaining: 0 });
    expect(aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(jobs.get(job.id)?.status).toBe('failed');
  });

  it('marca el cierre como forzado si un handler ignora el abort', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), { pollMs: 10_000 });
    let finish!: () => void;
    let started = false;
    scheduler.register('stuck', async () => {
      started = true;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    const job = jobs.add({ type: 'stuck', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    expect(started).toBe(true);
    const result = await scheduler.stop({ timeoutMs: 50 });
    expect(result).toEqual({ forced: true, remaining: 1 });
    // El handler sigue vivo y la base debe seguir abierta y usable.
    expect(jobs.get(job.id)?.status).toBe('failed');
    expect(env.db.raw.open).toBe(true);
    finish();
    await scheduler.drain();
    expect(jobs.get(job.id)?.status).toBe('failed');
  });

  it('reencola al arrancar solo los running cuyo efecto es seguro repetir', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), { pollMs: 10_000 });
    scheduler.register('reminder', async () => {}, { onInterrupted: 'retry' });
    scheduler.register('agent.intent', async () => {}, {
      onInterrupted: (job) => (job.payload.imageReady === true ? 'retry' : 'fail'),
    });
    scheduler.register('human.reply', async () => {}, { onInterrupted: 'fail' });
    const reminder = jobs.add({ type: 'reminder', runAt: Date.now() + 60_000, payload: {} });
    const intent = jobs.add({
      type: 'agent.intent',
      runAt: Date.now() + 60_000,
      payload: { goal: 'retomar' },
    });
    const imageReady = jobs.add({
      type: 'agent.intent',
      runAt: Date.now() + 60_000,
      payload: { imageReady: true, imageId: 'img-1' },
    });
    const lateReply = jobs.add({ type: 'human.reply', runAt: Date.now() + 60_000, payload: {} });
    for (const job of [reminder, intent, imageReady, lateReply]) {
      jobs.claim(job.id);
      expect(jobs.get(job.id)?.status).toBe('running');
    }
    scheduler.start();
    expect(jobs.get(reminder.id)?.status).toBe('pending');
    // El aviso de imagen comprueba `isDelivered`: repetirlo es seguro.
    expect(jobs.get(imageReady.id)?.status).toBe('pending');
    // Un intento normal o una respuesta tardía podrían duplicar un mensaje.
    expect(jobs.get(intent.id)?.status).toBe('failed');
    expect(jobs.get(intent.id)?.lastError).toContain('no se reintenta');
    expect(jobs.get(lateReply.id)?.status).toBe('failed');
    await scheduler.stop();
  });

  it('la recuperación en caliente aplica la misma política', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), { pollMs: 10_000 });
    scheduler.register('agent.intent', async () => {}, { onInterrupted: 'fail' });
    scheduler.register('reminder', async () => {}, { onInterrupted: 'retry' });
    const intent = jobs.add({ type: 'agent.intent', runAt: Date.now() + 60_000, payload: {} });
    const reminder = jobs.add({ type: 'reminder', runAt: Date.now() + 60_000, payload: {} });
    jobs.claim(intent.id);
    jobs.claim(reminder.id);
    const old = Date.now() - 10 * 60_000;
    env.db.prepare('UPDATE jobs SET updated_at = ? WHERE id IN (?, ?)').run(old, intent.id, reminder.id);
    await scheduler.tick(Date.now());
    expect(jobs.get(intent.id)?.status).toBe('failed');
    expect(jobs.get(reminder.id)?.status).toBe('pending');
    await scheduler.stop();
  });

  it('no reclama un job si canRun devuelve false', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    let ready = false;
    const scheduler = new Scheduler(jobs, logger, new Metrics(), {
      pollMs: 10_000,
      canRun: () => ready,
    });
    let ran = false;
    scheduler.register('gated', async () => {
      ran = true;
    });
    const job = jobs.add({ type: 'gated', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    expect(ran).toBe(false);
    expect(jobs.get(job.id)?.status).toBe('pending');
    // Pospuesto no es intento fallido: no acumula `attempts`.
    expect(jobs.get(job.id)?.attempts).toBe(0);
    ready = true;
    await scheduler.tick();
    await scheduler.drain();
    expect(ran).toBe(true);
    await scheduler.stop();
  });

  it('cancelar un job en curso aborta el handler y no pisa el estado', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const scheduler = new Scheduler(jobs, logger, new Metrics(), { pollMs: 10_000 });
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let effects = 0;
    scheduler.register('visible', async (_job, signal) => {
      started();
      await new Promise((resolve) => setTimeout(resolve, 40));
      // El efecto visible solo ocurre si nadie canceló durante la espera.
      if (!signal.aborted) effects += 1;
    });
    const job = jobs.add({ type: 'visible', runAt: Date.now() - 1, payload: {} });
    await scheduler.tick();
    await running;
    expect(cancelJob(jobs, job.id, scheduler)).toBe(true);
    await scheduler.drain();
    expect(effects).toBe(0);
    expect(jobs.get(job.id)?.status).toBe('cancelled');
    await scheduler.stop();
  });

  it('patchPayload fusiona el payload sin perder el resto', () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const job = jobs.add({
      type: 'reminder',
      runAt: Date.now() + 1_000,
      payload: { text: 'tomar agua', channelId: 'c1' },
    });
    expect(jobs.patchPayload(job.id, { deliveredAt: 123 })).toBe(true);
    expect(jobs.get(job.id)?.payload).toMatchObject({
      text: 'tomar agua',
      channelId: 'c1',
      deliveredAt: 123,
    });
  });
});

describe('ReminderService', () => {
  it('programa y entrega un recordatorio mencionando solo al autor', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const sent: Array<Record<string, unknown>> = [];
    const channel = {
      send: async (payload: Record<string, unknown>) => {
        sent.push(payload);
        return { id: 'msg' };
      },
    };
    const client = {
      channels: {
        fetch: async () => channel,
      },
    } as unknown as Client;
    const reminders = new ReminderService(jobs, client, env.memory, logger, new Metrics());
    const result = reminders.schedule({
      channelId: 'channel-1',
      userId: 'user-1',
      text: 'tomar agua',
      when: 'en 10 minutos',
      timezone: 'UTC',
    });
    expect(result.at).toBeGreaterThan(Date.now());
    const job = jobs.get(result.id);
    expect(job).not.toBeNull();
    await reminders.deliver(job!);
    expect(sent[0]?.content).toContain('<@user-1>');
    expect(sent[0]?.allowedMentions).toMatchObject({ users: ['user-1'], parse: [] });
    expect(env.memory.listAudit(5).some((entry) => entry.action === 'reminder.create')).toBe(true);
    expect(
      env.memory.recentMessages('channel-1').some((message) => message.role === 'assistant'),
    ).toBe(true);
  });

  it('falla si el canal ya no existe', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    const client = { channels: { fetch: async () => null } } as unknown as Client;
    const reminders = new ReminderService(jobs, client, env.memory, logger);
    const result = reminders.schedule({
      channelId: 'gone',
      userId: 'user-1',
      text: 'x',
      when: 'en 1 minuto',
    });
    await expect(reminders.deliver(jobs.get(result.id)!)).rejects.toThrow('ya no existe');
  });

  it('no reenvía si falla el registro posterior al envío', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    let sent = 0;
    const channel = {
      send: async () => {
        sent += 1;
        return { id: 'msg' };
      },
    };
    const client = {
      channels: { fetch: async () => channel },
    } as unknown as Client;
    const reminders = new ReminderService(jobs, client, env.memory, logger);
    const result = reminders.schedule({
      channelId: 'channel-1',
      userId: 'user-1',
      text: 'tomar agua',
      when: 'en 1 minuto',
    });
    // El envío ya ocurrió; el fallo secundario no debe escapar del handler
    // (si escapara, el job se reintentaría y el recordatorio saldría dos veces).
    env.memory.recordMessage = () => {
      throw new Error('disco lleno');
    };
    await expect(reminders.deliver(jobs.get(result.id)!)).resolves.toBeUndefined();
    expect(sent).toBe(1);
  });

  it('no reenvía un recordatorio reencolado si ya lleva la marca de entrega', async () => {
    env = createTestEnv();
    const jobs = new JobsRepo(env.db);
    let sent = 0;
    const channel = {
      send: async () => {
        sent += 1;
        return { id: 'msg' };
      },
    };
    const client = {
      channels: { fetch: async () => channel },
    } as unknown as Client;
    const reminders = new ReminderService(jobs, client, env.memory, logger);
    const result = reminders.schedule({
      channelId: 'channel-1',
      userId: 'user-1',
      text: 'tomar agua',
      when: 'en 1 minuto',
    });
    // El proceso muere justo después de enviar y antes de completar: el job
    // queda `running` con la marca persistida en el payload.
    const claimed = jobs.claim(result.id)!;
    await reminders.deliver(claimed);
    expect(sent).toBe(1);
    expect(jobs.get(result.id)?.payload.deliveredAt).toBeTypeOf('number');
    // El scheduler lo reencola (política `retry`) y lo vuelve a ejecutar.
    expect(jobs.requeue(result.id)).toBe(true);
    await reminders.deliver(jobs.get(result.id)!);
    expect(sent).toBe(1);
  });
});

describe('presencia', () => {
  it('parsea actividades con verbo', () => {
    expect(parseActivity('escuchando spotify')).toMatchObject({ name: 'spotify' });
    expect(parseActivity('jugando ajedrez')).toMatchObject({ name: 'ajedrez' });
    expect(parseActivity('jugando a ajedrez')).toMatchObject({ name: 'ajedrez' });
    expect(parseActivity('viendo una serie')).toMatchObject({ name: 'una serie' });
  });

  it('una frase sin verbo no se convierte en «jugando a»', () => {
    // Antes caía a Playing y Discord mostraba «Jugando a en modo chill».
    expect(parseActivity('en modo chill')).toBeNull();
    expect(parseActivity('leyendo el ambiente')).toBeNull();
    expect(parseActivity('   ')).toBeNull();
    expect(parseActivity('')).toBeNull();
  });

  it('relee el intervalo de rotación al cambiar settings', () => {
    vi.useFakeTimers();
    try {
      env = createTestEnv();
      let rotations = 0;
      const client = {
        user: { setPresence: () => { rotations += 1; } },
      } as unknown as Client;
      const presence = new PresenceService(client, env.settings, logger);
      env.settings.update({ presence: { intervalMs: 30_000 } });
      presence.start();
      expect(rotations).toBe(1);
      vi.advanceTimersByTime(30_000);
      expect(rotations).toBe(2);
      // El temporizador relee el valor al re-armarse.
      env.settings.update({ presence: { intervalMs: 120_000 } });
      vi.advanceTimersByTime(30_000);
      expect(rotations).toBe(3);
      vi.advanceTimersByTime(119_000);
      expect(rotations).toBe(3);
      vi.advanceTimersByTime(1_000);
      expect(rotations).toBe(4);
      presence.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('scheduleDailyAdaptive', () => {
  it('se re-arma cuando cambia la hora configurada', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-03T18:00:00Z'));
      let hour = 4;
      let fired = 0;
      const handle = scheduleDailyAdaptive(() => hour, 'UTC', () => {
        fired += 1;
      });
      // El poll detecta la nueva hora y re-arma para las 05:00 del día siguiente.
      hour = 5;
      vi.advanceTimersByTime(60_000);
      // 10 h desde las 18:00 son las 04:00: con la hora vieja ya habría saltado.
      vi.advanceTimersByTime(10 * 3_600_000 - 60_000);
      expect(fired).toBe(0);
      vi.advanceTimersByTime(3_600_000);
      expect(fired).toBe(1);
      handle.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
