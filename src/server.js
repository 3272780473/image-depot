import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, directories } from './config.js';
import { normalizeRequestedType } from './classifier.js';

function noCacheHeaders(response) {
  response.setHeader('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('Expires', '0');
  response.setHeader('Surrogate-Control', 'no-store');
  response.setHeader('CDN-Cache-Control', 'no-store');
}

function sendJson(response, status, value) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(`${JSON.stringify(value)}\n`);
}

export function createHttpServer(library, options = {}) {
  const imageDirectories = options.directories || directories;
  const logger = options.logger || library.logger;
  return http.createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      logger?.warn('HTTP method rejected', { method: request.method, path: request.url });
      sendJson(response, 405, { error: 'Method not allowed.' });
      return;
    }

    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    logger?.trace('HTTP request received', { method: request.method, path: url.pathname, remoteAddress: request.socket.remoteAddress });
    if (url.pathname === '/healthz') {
      sendJson(response, library.initialized ? 200 : 503, {
        status: library.initialized ? 'ok' : 'starting'
      });
      return;
    }
    if (url.pathname === '/api/stats') {
      noCacheHeaders(response);
      sendJson(response, 200, library.getStats());
      return;
    }
    if (!library.initialized) {
      sendJson(response, 503, { error: 'ImageDepot is not ready; check repair and startup logs.' });
      return;
    }

    if (url.pathname !== '/api/random' && url.pathname !== '/random') {
      logger?.debug('HTTP route not found', { path: url.pathname });
      sendJson(response, 404, { error: 'Not found.' });
      return;
    }

    noCacheHeaders(response);
    try {
      const type = normalizeRequestedType(url.searchParams.get('type') || 'auto', request.headers['user-agent'] || '');
      let image = library.pickRandom(type);
      for (let attempt = 0; image && attempt < 3; attempt += 1) {
        const absolutePath = path.join(imageDirectories.root, image.file);
        try {
          await fs.promises.access(absolutePath);
          response.statusCode = 200;
          response.setHeader('Content-Type', 'image/webp');
          response.setHeader('Content-Length', String(image.size));
          response.setHeader('Content-Disposition', `inline; filename="${image.type}-${image.id}.webp"`);
          response.setHeader('X-Image-ID', String(image.id));
          response.setHeader('X-Image-Type', image.type);
          response.setHeader('X-Image-Key', `${image.type}:${image.id}`);
          if (image.imageUid || image.uid) response.setHeader('X-Image-UID', String(image.imageUid || image.uid));
          response.setHeader('Vary', 'User-Agent');
          if (request.method === 'HEAD') {
            response.end();
            return;
          }
          logger?.debug('Random image served', { image: `${image.type}/${image.id}`, path: url.pathname });
          const stream = fs.createReadStream(absolutePath);
          stream.on('error', async (error) => {
            if (!response.headersSent) sendJson(response, 500, { error: 'Unable to read image.' });
            else response.destroy(error);
            if (error.code === 'ENOENT') {
              logger?.warn('Managed image is missing; scheduling integrity repair', { image: `${image.type}/${image.id}` });
              if (typeof library.handleMissingImage === 'function') {
                await library.handleMissingImage(image.type, image.id).catch(() => {});
              } else if (typeof library.removeMissingImage === 'function') {
                await Promise.resolve(library.removeMissingImage(image.type, image.id)).catch(() => {});
              }
            } else {
              logger?.error('Image stream failed without removing the index record', { image: `${image.type}/${image.id}`, error: error.message, code: error.code });
            }
          });
          stream.pipe(response);
          return;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          if (typeof library.handleMissingImage === 'function') {
            await library.handleMissingImage(image.type, image.id);
          } else if (typeof library.removeMissingImage === 'function') {
            await Promise.resolve(library.removeMissingImage(image.type, image.id));
          }
          image = library.pickRandom(type);
        }
      }
      sendJson(response, 404, { error: `No images available for ${type}.` });
    } catch (error) {
      logger?.warn('HTTP request rejected', { path: url.pathname, error: error.message });
      sendJson(response, 400, { error: error.message });
    }
  });
}
