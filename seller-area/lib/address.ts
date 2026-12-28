import type { Buyer } from '../types';
import { countryName } from './format';

export const addressLines = (b: Buyer): string[] => [b.name, b.address1, b.address2, [b.city, [b.state, b.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '), countryName(b.country)].filter((l): l is string => Boolean(l));
