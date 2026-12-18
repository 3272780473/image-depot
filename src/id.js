export function findFirstMissingId(images, firstImageId = 1001) {
  const used = new Set(images.map((image) => Number(image.id)).filter(Number.isSafeInteger));
  let candidate = firstImageId;
  while (used.has(candidate)) candidate += 1;
  return candidate;
}

export function nextImageId(images, firstImageId = 1001) {
  let maxId = firstImageId - 1;
  for (const image of images) {
    const id = Number(image.id);
    if (Number.isSafeInteger(id) && id > maxId) maxId = id;
  }
  return maxId + 1;
}
