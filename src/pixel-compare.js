import sharp from 'sharp';
import crypto from 'node:crypto';

function orientedDimensions(metadata) {
  const swap = [5, 6, 7, 8].includes(metadata.orientation);
  return {
    width: swap ? metadata.height : metadata.width,
    height: swap ? metadata.width : metadata.height
  };
}

function createReader(stream) {
  const iterator = stream[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  let ended = false;

  return {
    async read(maximumBytes) {
      while (pending.length < maximumBytes && !ended) {
        const next = await iterator.next();
        if (next.done) {
          ended = true;
          break;
        }
        const chunk = Buffer.from(next.value);
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      }
      if (!pending.length) return null;
      const length = Math.min(maximumBytes, pending.length);
      const output = pending.subarray(0, length);
      pending = pending.subarray(length);
      return output;
    },
    async close() {
      if (!ended && typeof iterator.return === 'function') await iterator.return();
    }
  };
}

/**
 * Compare equal-sized images in oriented sRGB RGB space.
 * Raw data is streamed in bounded row chunks to avoid holding two full decoded
 * images in memory at once.
 */
export async function comparePixelImages(leftPath, rightPath, options = {}) {
  const limitInputPixels = options.maxImagePixels === false ? false : (options.maxImagePixels || 60000000);
  const chunkRows = Number.isSafeInteger(options.chunkRows) && options.chunkRows > 0
    ? Math.min(options.chunkRows, 4096)
    : 128;

  const [leftMetadata, rightMetadata] = await Promise.all([
    sharp(leftPath, { limitInputPixels }).metadata(),
    sharp(rightPath, { limitInputPixels }).metadata()
  ]);

  const leftSize = orientedDimensions(leftMetadata);
  const rightSize = orientedDimensions(rightMetadata);

  if (!leftSize.width || !leftSize.height || !rightSize.width || !rightSize.height) {
    return { comparable: false, dimensionsMatch: false, reason: 'MISSING_DIMENSIONS' };
  }

  if (leftSize.width !== rightSize.width || leftSize.height !== rightSize.height) {
    return {
      comparable: false,
      dimensionsMatch: false,
      leftWidth: leftSize.width,
      leftHeight: leftSize.height,
      rightWidth: rightSize.width,
      rightHeight: rightSize.height,
      reason: 'DIMENSIONS_DIFFER'
    };
  }

  const width = leftSize.width;
  const height = leftSize.height;
  const totalPixels = width * height;
  const rowBytes = width * 3;
  const chunkBytes = rowBytes * chunkRows;
  const leftStream = sharp(leftPath, { limitInputPixels })
    .rotate()
    .toColourspace('srgb')
    .removeAlpha()
    .raw();
  const rightStream = sharp(rightPath, { limitInputPixels })
    .rotate()
    .toColourspace('srgb')
    .removeAlpha()
    .raw();
  const leftReader = createReader(leftStream);
  const rightReader = createReader(rightStream);

  const leftHash = crypto.createHash('sha256');
  const rightHash = crypto.createHash('sha256');
  let totalSamples = 0;
  let absoluteSum = 0;
  let squaredSum = 0;
  let maxChannelDifference = 0;
  let differentPixels = 0;

  try {
    while (true) {
      const [leftChunk, rightChunk] = await Promise.all([
        leftReader.read(chunkBytes),
        rightReader.read(chunkBytes)
      ]);

      if (leftChunk === null || rightChunk === null) {
        if (leftChunk !== rightChunk) throw new Error('Decoded pixel stream lengths differ.');
        break;
      }
      if (leftChunk.length !== rightChunk.length || leftChunk.length % 3 !== 0) {
        throw new Error('Decoded RGB stream is not aligned.');
      }

      leftHash.update(leftChunk);
      rightHash.update(rightChunk);

      for (let index = 0; index < leftChunk.length; index += 3) {
        let pixelDifferent = false;

        for (let channel = 0; channel < 3; channel += 1) {
          const difference = Math.abs(leftChunk[index + channel] - rightChunk[index + channel]);
          absoluteSum += difference;
          squaredSum += difference * difference;
          if (difference > maxChannelDifference) maxChannelDifference = difference;
          if (difference !== 0) pixelDifferent = true;
        }
        if (pixelDifferent) differentPixels += 1;
      }
      totalSamples += leftChunk.length;
    }
  } finally {
    await Promise.all([leftReader.close(), rightReader.close()]);
  }

  if (totalSamples !== totalPixels * 3) {
    throw new Error(`Decoded RGB byte count mismatch: expected ${totalPixels * 3}, got ${totalSamples}.`);
  }

  const mse = squaredSum / totalSamples;
  const rmse = Math.sqrt(mse);
  const mae = absoluteSum / totalSamples;
  const psnrDb = mse === 0 ? Infinity : 20 * Math.log10(255 / rmse);
  const leftPixelSha256 = leftHash.digest('hex');
  const rightPixelSha256 = rightHash.digest('hex');

  return {
    comparable: true,
    dimensionsMatch: true,
    width,
    height,
    totalPixels,
    pixelIdentical: leftPixelSha256 === rightPixelSha256,
    leftPixelSha256,
    rightPixelSha256,
    mae,
    rmse,
    maxChannelDifference,
    differentPixels,
    differentPixelPercent: (differentPixels / totalPixels) * 100,
    psnrDb
  };
}

export function isReencodedDuplicate(metrics, options = {}) {
  if (!metrics?.comparable || !metrics.dimensionsMatch) return false;
  if (metrics.pixelIdentical) return true;

  const maxMae = Number.isFinite(options.maxMae) ? options.maxMae : 3;
  const minPsnrDb = Number.isFinite(options.minPsnrDb) ? options.minPsnrDb : 35;
  return metrics.mae <= maxMae && metrics.psnrDb >= minPsnrDb;
}
