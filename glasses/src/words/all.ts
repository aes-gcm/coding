// The languages beside English. Each file must have every word: the types see to that.
import { addLanguage } from './index.ts';
import { de } from './de.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { it } from './it.ts';
import { ja } from './ja.ts';
import { ko } from './ko.ts';
import { pl } from './pl.ts';
import { pt } from './pt.ts';
import { ru } from './ru.ts';
import { tr } from './tr.ts';
import { uk } from './uk.ts';
import { zh } from './zh.ts';

for (const [id, words] of Object.entries({ de, es, fr, it, ja, ko, pl, pt, ru, tr, uk, zh })) addLanguage(id, words);
