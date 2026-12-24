import { grayToDisplay, hdgToRgb, rgbToHdg, type GrayModel, type Vec3 } from '../../engine/color/constantGray';
import { hexToRgb, rgbToHex } from '../../utils/colorWheelMath';
import { getValuePickerSettings, useValuePickerSettings } from '../valuePicker/valuePickerSettings';

/**
 * 鎖定灰度: a colour picked from the canvas, a picture or a swatch gives its hue and colourfulness only;
 * the painter's current grey stays. Colours set on purpose (wheel, sliders) are not held.
 */

/** The exact grey a held colour was made at: read back from 8-bit colours it would drift, pick after pick */
const madeAt = new Map<string, number>();
const MADE_MAX = 64;

const readGray = (hex: string, model: GrayModel): number =>
  madeAt.get(`${model}${hex}`) ?? rgbToHdg(hexToRgb(hex) as Vec3, model).gray;

/** `hex` moved to the grey of `current` */
export function withGrayOf(hex: string, current: string, model: GrayModel): string {
  const from = current.toUpperCase();
  if (hex.toUpperCase() === from) return from;
  const gray = readGray(from, model);
  const [r, g, b] = hdgToRgb({ ...rgbToHdg(hexToRgb(hex) as Vec3, model), gray }, model);
  const out = rgbToHex(r, g, b).toUpperCase();
  if (madeAt.size >= MADE_MAX) madeAt.clear();
  madeAt.set(`${model}${out}`, gray);
  return out;
}

/** The colour a pick puts in place of `current`: the picked one, or with 鎖定灰度 on, that one at the grey of `current` */
export function pickedColor(hex: string, current: string): string {
  const { lockGray, grayModel } = getValuePickerSettings();
  return lockGray ? withGrayOf(hex, current, grayModel) : hex;
}

/** So close to black or white that a slice holds one colour: every pick would look the same */
export const isGrayEdge = (display: number): boolean => display < 0.02 || display > 0.98;

/** Whether the lock is on, and whether `color` is too dark or light for it to leave any colour */
export function useGrayLock(color: string): { on: boolean; edge: boolean } {
  const { lockGray, grayModel } = useValuePickerSettings();
  return { on: lockGray, edge: lockGray && isGrayEdge(grayToDisplay(readGray(color.toUpperCase(), grayModel), grayModel)) };
}
