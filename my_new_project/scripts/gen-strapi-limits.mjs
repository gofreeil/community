// מייצר את src/lib/server/strapiLimits.table.ts מסכמות הבאקאנד (community-backend).
//
// למה: עמודת `string` ב-Strapi היא varchar(255). ערך ארוך יותר לא נדחה בצורה
// מסודרת — מסד הנתונים נכשל ו-Strapi מחזיר 500 גנרי, והרשומה כולה לא נשמרת
// בגלל שדה אחד (כך נפל טופס "הוסף עסק" באינדקס, 9.12.2026). הטבלה הזו מאפשרת
// ל-strapiClient לחתוך כל ערך חורג לפני השליחה, בכל נקודות הכתיבה באתר.
//
// הרצה (אחרי שינוי סכמה בבאקאנד):
//   node scripts/gen-strapi-limits.mjs [נתיב-ל-community-backend]
// ברירת המחדל: תיקיית community-backend שהיא אחות של תיקיית ה-git (community).

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const backend = resolve(process.argv[2] ?? join(here, '..', '..', '..', 'community-backend'));
const apiDir = join(backend, 'src', 'api');
if (!existsSync(apiDir)) {
	console.error(`לא נמצאה תיקיית הבאקאנד: ${apiDir}`);
	process.exit(1);
}

const STRING_COLUMN = 255;
/** @type {Record<string, Record<string, number>>} */
const table = {};

/** @param {string} file */
function addSchema(file) {
	const schema = JSON.parse(readFileSync(file, 'utf8'));
	const plural = schema?.info?.pluralName;
	if (!plural) return;
	/** @type {Record<string, number>} */
	const cols = {};
	for (const [key, attr] of Object.entries(schema.attributes ?? {})) {
		// רק `string`: text/json/richtext בלי הגבלה; email/enumeration/uid נדחים בוולידציה
		// של Strapi (400 ברור) ולא נחתכים בשקט, כי חיתוך היה משנה את משמעותם.
		if (attr?.type !== 'string') continue;
		cols[key] = Math.min(STRING_COLUMN, Number(attr.maxLength) || STRING_COLUMN);
	}
	if (Object.keys(cols).length) table[plural] = cols;
}

for (const name of readdirSync(apiDir)) {
	const ct = join(apiDir, name, 'content-types');
	if (!existsSync(ct)) continue;
	for (const sub of readdirSync(ct)) {
		const f = join(ct, sub, 'schema.json');
		if (existsSync(f)) addSchema(f);
	}
}
// משתמשי users-permissions (הרחבת הסכמה של הבאקאנד)
const userExt = join(backend, 'src', 'extensions', 'users-permissions', 'content-types', 'user', 'schema.json');
if (existsSync(userExt)) addSchema(userExt);

const sorted = Object.fromEntries(
	Object.entries(table)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([k, v]) => [k, Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))])
);

const out =
	`// נוצר אוטומטית ע"י scripts/gen-strapi-limits.mjs — לא לערוך ידנית.\n` +
	`// שם האוסף (pluralName, כמו ב-/api/<שם>) → עמודות string ואורכן המרבי.\n` +
	`// ראו strapiLimits.ts.\n\n` +
	`export const STRAPI_STRING_COLUMNS: Record<string, Record<string, number>> = ${JSON.stringify(sorted, null, '\t')};\n`;

const target = join(here, '..', 'src', 'lib', 'server', 'strapiLimits.table.ts');
writeFileSync(target, out);
console.log(`נכתב ${target}: ${Object.keys(sorted).length} אוספים`);
