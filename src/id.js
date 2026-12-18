const IMAGE_TYPES = new Set(['PC', 'PE']);

export function imageKey(type, id) {
  return `${type}:${Number(id)}`;
}

function categoryImages(images, type) {
  if (!IMAGE_TYPES.has(type)) throw new Error(`Unsupported image type: ${type}`);
  return images.filter((image) => image.type === type);
}

export function findFirstMissingId(images, type, firstImageId = 1001) {
  const used = new Set(
    categoryImages(images, type)
      .map((image) => Number(image.id))
      .filter(Number.isSafeInteger)
  );
  let candidate = firstImageId;
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

export function nextImageId(images, type, firstImageId = 1001) {
  let maxId = firstImageId - 1;
  for (const image of categoryImages(images, type)) {
    const id = Number(image.id);
    if (Number.isSafeInteger(id) && id > maxId) maxId = id;
  }
  return maxId + 1;
}
