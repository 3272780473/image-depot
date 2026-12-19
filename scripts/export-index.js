import path from 'node:path';
try {
  process.loadEnvFile(path.resolve('.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const { config, directories } = await import('../src/config.js');
const { MySqlIndexStore } = await import('../src/mysql-store.js');
const { writeManifestAtomic } = await import('../src/manifest.js');

const outputPath = path.resolve(process.argv[2] || path.join(config.dataDir, 'index-export.json'));
const store = new MySqlIndexStore(config);

try {
  await store.init(directories.index, config.firstImageId);
  const manifest = await store.exportManifest(config.firstImageId);
  await writeManifestAtomic(outputPath, manifest);
  console.log(JSON.stringify({
    output: outputPath,
    images: manifest.images.length,
    pending: manifest.pending.length,
    PC: manifest.images.filter((image) => image.type === 'PC').length,
    PE: manifest.images.filter((image) => image.type === 'PE').length
  }, null, 2));
} finally {
  await store.close();
}
