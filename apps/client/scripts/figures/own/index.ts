import { makeBag } from './bag';
import { makeCar } from './car';
import { makeCat } from './cat';
import { makeScooter } from './scooter';
import { makeSportbike } from './sportbike';
import { makeSportsCar } from './sportsCar';
import { makeUmbrella } from './umbrella';
import { makeVan } from './van';

export const OWN: Record<string, () => Promise<{ out: Uint8Array; map: string; info: unknown }>> = {
  cat: makeCat, car: makeCar, school_bag: makeBag, umbrella: makeUmbrella,
  van: makeVan, sports_car: makeSportsCar, scooter: makeScooter, sportbike: makeSportbike,
};
