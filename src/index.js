import { ImageLibrary } from './library.js';
import { createHttpServer } from './server.js';
import { config } from './config.js';

const library = new ImageLibrary();
let server;

async function shutdown(signal) {
  await library.logger.info('Shutdown signal received', { signal });
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await library.close();
  process.exit(0);
}

try {
  await library.init();
  server = createHttpServer(library, { logger: library.logger });
  server.listen(config.port, config.host, () => {
    void library.logger.info('HTTP server listening', { host: config.host, port: config.port });
  });
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
} catch (error) {
  await library.logger.error('Startup failed', { error: error.message, stack: error.stack });
  await library.close().catch(() => {});
  process.exitCode = 1;
}
