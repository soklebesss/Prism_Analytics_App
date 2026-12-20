import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4000);
const isProduction = process.env.NODE_ENV === 'production';

const { app, appDb } = createApp({ serveStaticClient: isProduction });

const server = app.listen(PORT, () => {
  console.log(`Prism Analytics API listening on http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => {
    appDb.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
