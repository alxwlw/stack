import { type Canon, parsePins } from './canon.ts';
import { catalogPresent } from './catalogs.ts';
import { type Exception, holdsItem } from './exceptions.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';
import {
	type ImageTarget,
	pinEdits,
	type PinScan,
	type PinSiteKind,
	pinSiteKind,
	type ToolchainPinParams,
} from './toolchain-pins.ts';

// Есть ли файл: undefined — путь есть, но текст не прочитан (каталог на его месте, сбой чтения), состояние неизвестно.
function filePresent(repo: Repo, path: string): boolean | undefined {
	if (!repo.paths.has(path)) return false;
	return repo.files.has(path) ? true : undefined;
}

// Пины, с которыми сверяются копии. Исключение на .prototools — репозиторий держит свой тулчейн:
// берутся строки его собственного файла (нет файла или он не разбирается — пинов нет). Иначе — пины
// канона: это пины файла, который будет у репозитория после sync, один sync двигает и их, и копии.
function pinsFor(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Record<string, string> {
	if (!holdsItem(exceptions, { file: '.prototools', present: filePresent(repo, '.prototools') }))
		return canon.pins;
	const own = repo.files.get('.prototools');
	if (own === undefined) return {};
	try {
		return parsePins(own);
	} catch {
		return {};
	}
}

// Версия записи каталога для тега образа; исключение { catalog, name } держит запись — репозиторий держит
// свою версию, тег не сверяется. Группы или записи нет — сверять не с чем.
function imageTargets(
	repo: Repo,
	canon: Canon,
	params: ToolchainPinParams,
	exceptions: readonly Exception[],
): ImageTarget[] {
	return (params.images ?? []).map((img) => {
		const group = Object.hasOwn(canon.catalogs, img.catalog)
			? canon.catalogs[img.catalog]
			: undefined;
		const held = holdsItem(exceptions, {
			catalog: img.catalog,
			name: img.package,
			present: catalogPresent(repo, img.catalog, img.package),
		});
		const version =
			held || group === undefined || !Object.hasOwn(group, img.package)
				? undefined
				: group[img.package];
		return { image: img.image, tagPrefix: img.tagPrefix, version };
	});
}

/** Файлы с местами версий (Dockerfile и workflow), кроме тех, что пишет канон, по порядку путей. */
export function pinFiles(
	repo: Repo,
	canon: Canon,
): { path: string; kind: PinSiteKind; text: string }[] {
	const owned = new Set(canon.files.map((f) => f.dest));
	const out: { path: string; kind: PinSiteKind; text: string }[] = [];
	for (const path of [...repo.files.keys()].sort()) {
		const kind = pinSiteKind(path);
		if (kind === undefined || owned.has(path)) continue;
		out.push({ path, kind, text: repo.files.get(path) as string });
	}
	return out;
}

// Копии пинов тулчейна в Dockerfile и workflow: одна находка на файл, правка — список вставок по смещениям.
// Файлы, которыми владеет канон, правило не смотрит (pinFiles) — все dest, и verbatim (их текст целиком задаёт
// planFiles или удерживает исключение), и засеваемые (create-if-absent): `write` канона несовместим со вставками
// правил, а вставки разных правил одного файла sync сливает в один список. Среди dest сегодня нет файлов с
// копиями пинов — это закрепляет тест «в канон-файлах копий пинов нет».
export function planToolchainPins(
	repo: Repo,
	canon: Canon,
	params: ToolchainPinParams,
	exceptions: readonly Exception[],
): Drift[] {
	const pins = pinsFor(repo, canon, exceptions);
	const scan: PinScan = {
		latest: params.latest ?? false,
		sites: params.sites ?? [],
		images: imageTargets(repo, canon, params, exceptions),
	};
	// Образ, названный дважды, читается по первой записи — как uniqueByStart берёт первую копию.
	const images = new Map((params.images ?? []).toReversed().map((img) => [img.image, img]));
	const drifts: Drift[] = [];
	for (const { path, kind, text } of pinFiles(repo, canon)) {
		const { edits, changes } = pinEdits(kind, text, pins, scan);
		if (changes.length === 0) continue;
		const tails: string[] = [];
		if (changes.some((c) => c.follows === undefined)) tails.push('pin copies follow .prototools');
		for (const image of new Set(changes.filter((c) => c.follows).map((c) => c.tool))) {
			const img = images.get(image);
			if (img !== undefined) {
				tails.push(`the tag of ${image} follows ${img.package} of catalog ${img.catalog}`);
			}
		}
		const moves = new Set(changes.map((c) => `${c.tool} ${c.from} → ${c.to}`));
		drifts.push({
			code: 'toolchain-pin',
			target: path,
			file: path,
			message: `${changes
				.map((c) => `${c.tool} ${c.from} instead of ${c.to} (line ${c.line})`)
				.join(', ')}: ${tails.join('; ')}`,
			fix: `${path}: ${[...moves].join(', ')}`,
			change: { kind: 'splice', file: path, edits },
		});
	}
	return drifts;
}
