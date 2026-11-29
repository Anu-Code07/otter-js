export function resolvePetAsset(relativePath: string): string {
  return `./assets/${relativePath}`;
}

export function idleSpritePath(petId = 'otter'): string {
  return resolvePetAsset(`pets/${petId}/idle/frame-00.png`);
}
