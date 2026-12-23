import type { Exception } from './exceptions.ts';
import type { TextEdit } from './text-edits.ts';

interface FindingBase {
	target: string;
	message: string;
	suppressedBy?: Exception;
}

// Предмет находки — данные для сопоставления с исключением из файла настроек потребителя: файл — его dest,
// запись каталога — catalog+name, inline-version — name; у catalog-source — по виду находки: чужой
// каталог (catalog+name) или файл с записью overrides (file). Адрес из них строит exceptions.ts.
// Находка без предмета подавляется, только если таблица ADDRESS там даёт её коду постоянный файл
// (package-manager, moon-toolchain-version); остальные не гасит никакое исключение.
export type Finding = FindingBase &
	(
		| {
				code:
					| 'file-drift'
					| 'file-missing'
					| 'moon-default-branch'
					| 'toolchain-pin'
					| 'action-input-pin'
					| 'release-age'
					| 'moon-v1-toolchain'
					| 'canon-not-extended'
					| 'catalog-source';
				file: string;
		  }
		| {
				code: 'catalog-drift' | 'catalog-missing' | 'catalog-unused' | 'catalog-source';
				catalog: string;
				name: string;
		  }
		| { code: 'inline-version' | 'release-age-exclude'; name: string }
		| {
				code:
					| 'package-manager'
					| 'engines-node'
					| 'renovate-preset'
					| 'dependabot-config'
					| 'moon-toolchain-version'
					| 'unreadable-file'
					| 'stale-exception'
					| 'peer-dependency'
					| 'stale-peer-baseline'
					| 'peers-unavailable'
					| 'repo-rules-violation'
					| 'stale-repo-rules-baseline'
					| 'repo-rules-unavailable'
					| 'guardrails-violation'
					| 'guardrails-unavailable'
					| 'workflow-hygiene';
		  }
	);
export type FindingCode = Finding['code'];
export type FindingOf<C extends FindingCode> = Finding & { code: C };

// Правка одного файла как данные: применитель собирает правки по файлу и пишет его один раз.
// yaml-append называет намерение («в последовательности по пути есть ещё один элемент»), позицию и
// создание последовательности решает применитель, поэтому вставки разных правил не зависят друг от друга. Правки одной
// переведённой пары catalog-source (ссылки, удаление прежней записи, запись канона) верны только вместе: порознь их не
// удерживают (комментарий plan в check.ts).
export type Change =
	| { file: string; kind: 'write'; content: string }
	| { file: string; kind: 'splice'; edits: readonly TextEdit[] }
	| { file: string; kind: 'yaml-set'; path: (string | number)[]; value: string | number }
	| { file: string; kind: 'yaml-append'; path: string[]; value: string }
	| { file: string; kind: 'yaml-delete'; path: string[] }
	| { file: string; kind: 'json-set'; path: string[]; value: string };

// Расхождение, которое sync умеет закрыть: находка плюс правка. check печатает message,
// sync — fix после applyChanges. Правила из deps.ts дают Finding без правки — только отчёт.
export type Drift = Finding & { fix: string; change: Change };

// Drift — находка, которую закрывает `stack sync` (у неё есть change); остальное правят руками.
export function isDrift(f: Finding): f is Drift {
	return 'change' in f;
}
