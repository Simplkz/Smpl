// Where Offerme works (TAP-026): only Aktobe Region, so the city choice lists only Aktobe and says that the
// service works only in Aktobe Region. Other cities come back here when the service reaches them (TAP-023
// kept a list of 20 cities marked "soon"). Nothing about the choice is stored.
import type { Text } from './data.ts';

export interface City { code: string; name: Text; served: boolean }

export const cities: City[] = [
  { code: 'aktobe', name: { ru: 'Актобе', kk: 'Ақтөбе', en: 'Aktobe' }, served: true },
];

export const defaultCity = cities[0];
export const findCity = (code: string) => cities.find((city) => city.code === code);
