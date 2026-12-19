import crypto from 'node:crypto';

const stores = new Map();

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export class MemoryIndexStore {
  constructor() {
    this.state = null;
  }

  async init(indexPath, firstImageId = 1001) {
    const key = indexPath;
    if (!stores.has(key)) {
      stores.set(key, { images: [], pending: [], jobs: [], nextJobId: 1, firstImageId });
    }
    this.state = stores.get(key);
    this.state.firstImageId = firstImageId;
  }

  async loadManifest(firstImageId = 1001) {
    if (!this.state) {
      return {
        version: 3, firstImageId, nextIds: { PC: firstImageId, PE: firstImageId },
        updatedAt: new Date().toISOString(), images: [], pending: []
      };
    }
    return {
      version: 3,
      firstImageId,
      nextIds: { PC: firstImageId, PE: firstImageId },
      updatedAt: new Date().toISOString(),
      images: clone(this.state.images),
      pending: clone(this.state.pending)
    };
  }

  async syncManifest(manifest) {
    if (!this.state) throw new Error('MemoryIndexStore is not initialized.');
    this.state.images = clone(manifest.images.map((record) => ({
      ...record,
      imageUid: record.imageUid || record.uid || crypto.randomUUID()
    })));
    this.state.pending = clone(manifest.pending.map((record) => ({
      ...record,
      imageUid: record.imageUid || record.uid || crypto.randomUUID()
    })));
  }

  async insertPending(record) {
    this.state.pending.push(clone({ ...record, imageUid: record.imageUid || crypto.randomUUID() }));
  }

  async commitUpload(record, pending) {
    this.state.images.push(clone(record));
    this.state.pending = this.state.pending.filter((item) => !(item.type === pending.type && item.id === pending.id));
  }

  async removePending(record) {
    this.state.pending = this.state.pending.filter((item) => !(item.type === record.type && item.id === record.id));
  }

  async deleteImage(type, id) {
    this.state.images = this.state.images.filter((item) => !(item.type === type && item.id === id));
  }

  async createRepairJob(job) {
    const id = this.state.nextJobId++;
    this.state.jobs.push({ id, ...clone(job), state: 'prepared' });
    return id;
  }

  async updateRepairJobState(id, state, lastError = null) {
    const job = this.state.jobs.find((item) => item.id === id);
    if (job) {
      job.state = state;
      job.lastError = lastError;
    }
  }

  async getOpenRepairJobs() {
    return clone(this.state.jobs.filter((item) => item.state !== 'completed'));
  }

  async commitRepairJob(job) {
    this.state.images = this.state.images.filter((image) => !(image.type === job.type && image.id === job.missingId));
    const record = this.state.images.find((image) => image.imageUid === job.imageUid);
    if (record) {
      record.id = job.missingId;
      record.file = job.targetPath;
    }
    await this.updateRepairJobState(job.id, 'completed');
  }

  async close() {}
}
