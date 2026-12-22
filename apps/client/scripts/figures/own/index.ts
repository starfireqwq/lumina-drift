import { makeBag } from './bag';
import { makeCar } from './car';
import { makeCat } from './cat';
import { makeUmbrella } from './umbrella';

export const OWN: Record<string, () => Promise<{ out: Uint8Array; map: string; info: unknown }>> = { cat: makeCat, car: makeCar, school_bag: makeBag, umbrella: makeUmbrella };
