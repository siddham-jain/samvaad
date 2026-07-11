export type PaletteName = 'sunshine' | 'candy' | 'forest';

// Clinical Calm palette family. All three keep light pastel FILLS (so the
// universal dark-ink text stays legible) and carry the saturated brand colour
// in the "-deep" tokens. "sunshine" is the canonical teal/coral system and
// mirrors the :root defaults in global.css; "candy" is a cooler indigo variant
// and "forest" a warmer sage variant.
const PALETTES: Record<PaletteName, Record<string, string>> = {
  sunshine: {
    '--cream': '#EEF3F1', '--cream-2': '#E1EAE7',
    '--peach': '#FFD8CC', '--peach-deep': '#FF7A59',
    '--butter': '#C7E6DF', '--butter-deep': '#0E8C7A',
    '--mint': '#D6EDE7', '--mint-deep': '#4FA593',
    '--sky': '#D3E4EF', '--sky-deep': '#5A8FB5',
    '--rose': '#F6C7BF', '--rose-deep': '#D65A47',
  },
  candy: {
    '--cream': '#EEF1F6', '--cream-2': '#E2E7F0',
    '--peach': '#FFD3D8', '--peach-deep': '#F0637A',
    '--butter': '#CBDDF2', '--butter-deep': '#3E6DB0',
    '--mint': '#D3E7EA', '--mint-deep': '#4FA0A5',
    '--sky': '#DAD3F2', '--sky-deep': '#7A6FD0',
    '--rose': '#F6C7BF', '--rose-deep': '#D65A47',
  },
  forest: {
    '--cream': '#F0F2EA', '--cream-2': '#E4E9D9',
    '--peach': '#FBD9BE', '--peach-deep': '#D98A4A',
    '--butter': '#CFE3C7', '--butter-deep': '#4F8A5C',
    '--mint': '#D9EAD0', '--mint-deep': '#6FA35F',
    '--sky': '#D2E2DE', '--sky-deep': '#5F978F',
    '--rose': '#EEC7B8', '--rose-deep': '#C46F55',
  },
};

export function applyPalette(name: PaletteName) {
  const p = PALETTES[name] ?? PALETTES.sunshine;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p)) root.style.setProperty(k, v);
}

export function applyIntensity(intensity: number) {
  // Clinical Calm uses hairlines — keep strokes thin at every intensity.
  const root = document.documentElement;
  root.style.setProperty('--stroke', intensity >= 1.5 ? '2px' : intensity <= 0.6 ? '1px' : '1.5px');
  root.style.setProperty('--stroke-thick', intensity >= 1.5 ? '2px' : intensity <= 0.6 ? '1px' : '1.5px');
}
