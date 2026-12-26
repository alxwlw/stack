import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'bun:test';
import JSON5 from 'json5';

// Ночное окно — отдельный пресет, а не часть канона: расписание канон оставляет за потребителем,
// и окно подключает тот, чей Renovate запускается ночью (таймером хоста), а не каждый, кто взял канон.
const ROOT = join(import.meta.dir, '..', '..', '..');
const NIGHT_PRESET = 'github>alxwlw/stack//renovate/night.json5#v1';

const source = readFileSync(join(ROOT, 'renovate', 'night.json5'), 'utf8');
const preset = JSON5.parse(source) as Record<string, unknown>;

test('night: только окно, его часовой пояс и запрет пересборок вне окна — других решений за потребителя нет', () => {
	expect(Object.keys(preset).sort()).toStrictEqual([
		'$schema',
		'schedule',
		'timezone',
		'updateNotScheduled',
	]);
	expect(preset.schedule).toStrictEqual(['before 7am']);
	expect(preset.timezone).toBe('Europe/Warsaw');
	expect(preset.updateNotScheduled).toBe(false);
	// шапка файла называет строку подключения, которой пользуются потребители
	expect(source).toContain(`'${NIGHT_PRESET}'`);
});
