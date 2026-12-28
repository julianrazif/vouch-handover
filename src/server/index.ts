import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const app = createApp({ logger: true });

app
  .listen({ port, host })
  .then((address) => {
    app.log.info(
      {
        event: 'server.started',
        address,
        model: process.env.LLM_MODEL ?? 'claude-sonnet-5-5',
        llmConfigured: Boolean(
          process.env.LLM_BASE_URL && process.env.LLM_API_KEY,
        ),
      },
      'Vouch night-shift handover service is listening',
    );
  })
  .catch((err) => {
    app.log.fatal({ err }, 'Failed to start server');
    process.exit(1);
  });
