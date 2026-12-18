import { ImageLibrary } from './library.js';
import { createHttpServer } from './server.js';
import { config } from './config.js';

const library = new ImageLibrary();
let server;

async function shutdown(signal) {
  console.log(`${signal} received; shutting down.`);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await library.close();
  process.exit(0);
}

try {
  await library.init();
  server = createHttpServer(library);
  server.listen(config.port, config.host, () => {
    console.log(`ImageDepot listening on http://${config.host}:${config.port}`);
  });
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
} catch (error) {
  console.error('Startup failed:', error);
  await library.close().catch(() => {});
  process.exitCode = 1;
}
