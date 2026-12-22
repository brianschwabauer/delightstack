/** The options for creating a color hash */
export interface ColorHashOptions {
	/** The minimum hue to select. @default 0 */
	minHue?: number;

	/** The maximum hue to select. @default 360 */
	maxHue?: number;

	/** The saturation (from 0 - 1) of the color. @default .25 */
	saturation?: number;

	/** The lightness/brightness (from 0 - 1) of the color. @default .5 */
	lightness?: number;

	/** The random variation (from 0 - 1) to add to the saturation/lightness. @default .2 */
	variation?: number;

	/** The random variation (from 0 - 1) to add to saturation. If not provided, uses 'variation' */
	saturationVariation?: number;

	/** The random variation (from 0 - 1) to add to lightness. If not provided, uses 'variation' */
	lightnessVariation?: number;
}

/** Returns a css color string from a hashed version of the given text string */
export function colorHash(text?: string, options?: ColorHashOptions) {
	const seed = 131;
	const seed2 = 137;
	let hash = 0;
	// make hash more sensitive for short string like 'a', 'b', 'c'
	const str = (text || '') + 'x';
	// Note: Number.MAX_SAFE_INTEGER equals 9007199254740991
	const MAX_SAFE_INTEGER = Math.floor(9007199254740991 / seed2);
	for (let i = 0; i < str.length; i++) {
		if (hash > MAX_SAFE_INTEGER) {
			hash = Math.floor(hash / seed2);
		}
		hash = hash * seed + str.charCodeAt(i);
	}
	const minHue = Math.max(0, Math.min(360, options?.minHue ?? 0));
	const maxHue = Math.max(0, Math.min(360, options?.maxHue ?? 360), minHue);
	const saturation = Math.max(0, Math.min(1, options?.saturation ?? 0.25));
	const lightness = Math.max(0, Math.min(1, options?.lightness ?? 0.5));
	const defaultVariation = options?.variation ?? 0.2;
	const saturationVariation = options?.saturationVariation ?? defaultVariation;
	const lightnessVariation = options?.lightnessVariation ?? defaultVariation;
	const lSeed = 919; // note that 919 is a prime
	const lRandom = ((hash % lSeed) / lSeed) * lightnessVariation;
	const cSeed = 359; // note that 359 is a prime
	const cRandom = ((hash % cSeed) / cSeed) * saturationVariation;
	const hueSeed = 727; // note that 727 is a prime
	const hueRandom = (hash % hueSeed) / hueSeed;
	const l = Math.max(0, Math.min(1, lightness - lightnessVariation / 2 + lRandom));
	const c = Math.max(0, Math.min(1, saturation - saturationVariation / 2 + cRandom)) / 2;
	const h = hueRandom * (maxHue - minHue) + minHue;
	return `oklch(${l.toFixed(2)} ${c.toFixed(2)} ${h.toFixed(2)})`;
}
