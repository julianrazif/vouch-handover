import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HandoverRequestSchema } from './schema.js';
import {
  OpenAiCompatibleReconciler,
  UpstreamGenerationError,
  type Reconciler,
} from './llm.js';
import { generateHandover } from './service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface AppOptions {
  reconciler?: Reconciler;
  logger?: boolean;
  dataDir?: string;
  staticDir?: string;
}

function resolveDefaultDataDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'data'),
    path.resolve(__dirname, '../../../data'),
    path.resolve(__dirname, '../../data'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'events.json'))) {
      return dir;
    }
  }
  return candidates[0];
}

function resolveDefaultStaticDir(): string {
  const candidates = [
    path.resolve(process.cwd(), 'dist/client'),
    path.resolve(__dirname, '../../client'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function createApp(options: AppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: process.env.LOG_LEVEL ?? 'info',
            base: { service: 'vouch-handover' },
          },
    bodyLimit: 2 * 1024 * 1024, // 2MB max payload
  });

  const reconciler: Reconciler =
    options.reconciler ??
    new OpenAiCompatibleReconciler({
      baseUrl: process.env.LLM_BASE_URL ?? '',
      apiKey: process.env.LLM_API_KEY ?? '',
      model: process.env.LLM_MODEL ?? 'claude-sonnet-5-5',
      timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 55_000),
    });

  const dataDir = options.dataDir ?? resolveDefaultDataDir();
  const staticDir = options.staticDir ?? resolveDefaultStaticDir();

  // Ensure malformed JSON and parser errors return clean 400 JSON
  app.setErrorHandler((err: any, request, reply) => {
    if (err?.statusCode === 400 || err?.code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      request.log.warn(
        {
          event: 'handover.invalid_request',
          url: request.url,
          reason: err.message,
        },
        'Rejected malformed request body',
      );
      return reply.code(400).send({
        error: 'Bad Request',
        message: err.message || 'Malformed JSON body',
      });
    }

    if (err instanceof UpstreamGenerationError) {
      request.log.error(
        {
          event: 'handover.generation_failed',
          statusCode: err.statusCode,
          reason: err.message,
          causeDetail: err.causeDetail,
        },
        'Handover generation failed upstream',
      );
      return reply.code(err.statusCode).send({
        error: 'Handover Generation Failed',
        message: err.message,
      });
    }

    request.log.error(
      {
        event: 'server.unhandled_error',
        err,
      },
      'Unhandled server error',
    );
    return reply.code(500).send({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred while processing the request.',
    });
  });

  app.get('/healthz', async () => {
    return {
      status: 'ok',
      service: 'vouch-handover',
      modelConfigured: Boolean(
        options.reconciler ||
          (process.env.LLM_BASE_URL && process.env.LLM_API_KEY),
      ),
    };
  });

  app.get('/api/sample', async (_request, reply) => {
    const eventsPath = path.join(dataDir, 'events.json');
    const prosePath = path.join(dataDir, 'night-logs.md');

    if (!fs.existsSync(eventsPath) || !fs.existsSync(prosePath)) {
      return reply.code(404).send({
        error: 'Sample Data Not Found',
        message: 'Bundled sample data files are unavailable.',
      });
    }

    const eventsDoc = JSON.parse(fs.readFileSync(eventsPath, 'utf8'));
    const proseText = fs.readFileSync(prosePath, 'utf8');

    return {
      hotel: eventsDoc.hotel,
      events: eventsDoc.events,
      proseText,
      availableMornings: ['2026-05-29', '2026-05-30', '2026-05-28', '2026-05-27'],
    };
  });

  app.post('/handover', async (request, reply) => {
    if (
      request.body === null ||
      typeof request.body !== 'object' ||
      Array.isArray(request.body)
    ) {
      request.log.warn(
        {
          event: 'handover.validation_failed',
          reason: 'Request body must be a JSON object',
        },
        'Invalid handover request body type',
      );
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'Request body must be a JSON object',
      });
    }

    const parsed = HandoverRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({
        path: i.path.join('.'),
        message: i.message,
      }));
      request.log.warn(
        {
          event: 'handover.validation_failed',
          issues,
        },
        'Handover request failed schema validation',
      );
      return reply.code(400).send({
        error: 'Validation Error',
        message: 'Invalid request payload',
        issues,
      });
    }

    const result = await generateHandover(parsed.data, reconciler, request.log);
    return reply.code(200).send(result);
  });

  if (fs.existsSync(staticDir)) {
    app.register(fastifyStatic, {
      root: staticDir,
      prefix: '/',
    });

    app.setNotFoundHandler((request, reply) => {
      if (
        request.method === 'GET' &&
        !request.url.startsWith('/api/') &&
        !request.url.startsWith('/handover') &&
        !request.url.startsWith('/healthz')
      ) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({
        error: 'Not Found',
        message: `Route ${request.method} ${request.url} not found`,
      });
    });
  }

  return app;
}
