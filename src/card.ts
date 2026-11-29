import { invoke } from '@tauri-apps/api/core';
import { resolvePetAsset } from './services/assetPaths';
import { formatTokens, weightLabel, weightScale, type DayStats } from './stats';

const W = 1200;
const H = 630;
const FONT = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** Draw the daily brag card (Twitter/LinkedIn 1200×630). */
export async function renderCard(petId: string, petName: string, tokens: number, s: DayStats): Promise<string> {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;

  g.fillStyle = '#fdf6e3';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#7ec8e3';
  g.fillRect(0, H - 150, W, 150);
  g.strokeStyle = '#3b2f2f';
  g.lineWidth = 12;
  g.strokeRect(6, 6, W - 12, H - 12);

  // The pet, stretched by how much it ate today.
  const sprite = await loadImage(resolvePetAsset(`pets/${petId}/celebrate/frame-01.png`));
  const scale = weightScale(tokens);
  const size = 360;
  const pw = size * scale;
  g.drawImage(sprite, 230 - pw / 2, H - 150 - size * 0.73, pw, size); // feet on the water line

  g.fillStyle = '#3b2f2f';
  g.font = `bold 44px ${FONT}`;
  g.fillText(`${petName}'s day with Claude`, 440, 100);

  const rows: Array<[string, string]> = [
    ['🍣', `${formatTokens(tokens)} tokens eaten`],
    ['🚢', `${s.shipped} tasks shipped`],
    ['✋', `${s.approvals} approvals`],
    ['😱', `${s.panics} test panics`],
    ['🐟', `${s.fish} fish caught · best combo ${s.bestCombo}`],
  ];
  g.font = `32px ${FONT}`;
  rows.forEach(([icon, text], i) => g.fillText(`${icon}  ${text}`, 440, 175 + i * 52));

  g.font = `bold 40px ${FONT}`;
  g.fillStyle = '#c0392b';
  g.fillText(`weight: ${weightLabel(tokens).toUpperCase()}`, 440, 450);

  g.fillStyle = '#fdf6e3';
  g.font = `bold 28px ${FONT}`;
  g.fillText('PixelPaw · a desktop pet for Claude Code', 440, H - 80);
  g.font = `24px ${FONT}`;
  g.fillText('github.com/Anu-Code07/otter-js', 440, H - 42);

  return c.toDataURL('image/png');
}

/** Save to Downloads (revealed in Finder/Explorer) and try the clipboard for quick pasting. */
export async function shareCard(dataUrl: string): Promise<string> {
  const path = await invoke<string>('save_card', { dataUrl });
  try {
    const blob = await (await fetch(dataUrl)).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  } catch {
    // ponytail: clipboard is a bonus; the file in Downloads is the real output
  }
  return path;
}
