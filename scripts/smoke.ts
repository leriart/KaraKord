import assert from 'node:assert/strict';
import { logger } from '../src/logger.js';
import { OpenClawBrain } from '../src/brain/openclaw.js';
import { handleMessageCreate, type HandlerDeps } from '../src/handlers/messageCreate.js';
import { ResponseService } from '../src/actions/responder.js';
import { CostService } from '../src/observability/cost.js';
import { HealthService } from '../src/observability/health.js';
import { Metrics } from '../src/observability/metrics.js';
import { extractFacts } from '../src/memory/facts.js';
import { createTestEnv } from '../test/helpers/env.js';
import { createFakeMessage } from '../test/helpers/fakeDiscord.js';
import { respondJson, respondSse, startFakeGateway } from '../test/helpers/fakeGateway.js';

async function main(): Promise<void> {
  const env = createTestEnv({ LOG_LEVEL: 'error' });
  const gateway = await startFakeGateway((call, response) => {
    const sessionKey = String(call.headers['x-openclaw-session-key'] ?? '');
    if (sessionKey.includes('participation:judge')) {
      respondJson(response, 200, {
        model: 'openclaw/karakord',
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                action: 'reply',
                reason: 'me llaman por mi nombre',
                score: 0.95,
                mentionAuthor: false,
                useVoice: false,
                emoji: null,
                stickerId: null,
                gifSearch: null,
                meme: null,
              }),
            },
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      });
      return;
    }
    respondSse(response, ['Hola, ', 'Alex. ¿Todo bien?'], { usage: true });
  });
  try {
    const brain = new OpenClawBrain({
      baseUrl: gateway.url,
      token: 'smoke-token',
      agentId: 'karakord',
      maxRetries: 0,
      timeoutMs: 2_000,
    });
    const metrics = new Metrics();
    const cost = new CostService(env.memory, env.settings, metrics);
    const responder = new ResponseService({
      brain,
      memory: env.memory,
      settings: env.settings,
      cost,
      metrics,
      logger,
      sessionPrefix: 'karakord',
    });
    const deps: HandlerDeps = {
      client: createFakeMessage().client as never,
      brain,
      memory: env.memory,
      settings: env.settings,
      cost,
      metrics,
      responder,
      logger,
      config: env.config,
    };

    env.memory.ensureUser('user-1', 'Alex');
    await env.memory.saveFacts('user-1', extractFacts('me llamo Alex'), {
      scope: 'guild',
      channelId: 'channel-1',
      subjectName: 'Alex',
    });

    const fake = createFakeMessage({
      id: 'smoke-message',
      content: 'hola KaraKord, como me llamo?',
      mentioned: true,
    });
    await handleMessageCreate(fake.message, deps);
    assert.equal(fake.sent.length, 1, 'el smoke debe enviar exactamente una respuesta');
    const replyCalls = gateway.calls.filter(
      (call) => !String(call.headers['x-openclaw-session-key'] ?? '').includes('participation:judge'),
    );
    assert.equal(replyCalls.length, 1, 'el gateway debe recibir una peticion de respuesta');
    assert.match(fake.sent[0]?.content ?? '', /Hola, Alex/);
    const body = replyCalls[0]?.body as { messages?: Array<{ content?: string }> };
    assert.ok(
      (body.messages?.[0]?.content ?? '').includes('Alex se llama Alex'),
      'el recall debe inyectar el hecho en el contexto',
    );

    const health = new HealthService(brain, env.memory, cost, metrics, logger, {});
    const snapshot = await health.check();
    assert.equal(snapshot.ok, true);

    const recall = await env.memory.recall({
      query: 'como se llama el autor',
      topK: 5,
      scope: 'guild',
      channelId: 'channel-1',
    });
    assert.ok(recall.hits.length > 0, 'el recall debe devolver al menos un hit');

    console.log(
      JSON.stringify(
        {
          ok: true,
          discord: 'fake (sin token real)',
          gateway: 'fake',
          reply: fake.sent[0]?.content,
          gatewayCalls: replyCalls.length,
          recallHits: recall.hits.length,
          facts: env.memory.stats().facts,
          health: snapshot.ok,
          costCents: env.memory.stats().costTodayCents,
        },
        null,
        2,
      ),
    );
  } finally {
    await gateway.close();
    env.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
