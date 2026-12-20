import { type Canon, parsePins } from './canon.ts';
import type { Exception } from './exceptions.ts';
import type { Drift } from './findings.ts';
import type { Repo } from './repo.ts';
import {
	type ImageTarget,
	type PinScan,
	pinSiteKind,
	rewritePinCopies,
	type ToolchainPinParams,
} from './toolchain-pins.ts';

// Пины, с которыми сверяются копии. Исключение на .prototools — репозиторий держит свой тулчейн:
// берутся строки его собственного файла (нет файла или он не разбирается — пинов нет). Иначе — пины
// канона: это пины файла, который будет у репозитория после sync, один sync двигает и их, и копии.
function pinsFor(
	repo: Repo,
	canon: Canon,
	exceptions: readonly Exception[],
): Record<string, string> {
	if (!exceptions.some((e) => e.file === '.prototools')) return canon.pins;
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
	canon: Canon,
	params: ToolchainPinParams,
	exceptions: readonly Exception[],
): ImageTarget[] {
	return (params.images ?? []).map((img) => {
		const group = Object.hasOwn(canon.catalogs, img.catalog)
			? canon.catalogs[img.catalog]
			: undefined;
		const held = exceptions.some((e) => e.catalog === img.catalog && e.name === img.package);
		const version =
			held || group === undefined || !Object.hasOwn(group, img.package)
				? undefined
				: group[img.package];
		return { image: img.image, tagPrefix: img.tagPrefix, version };
	});
}

// Копии пинов тулчейна в Dockerfile и workflow: одна находка на файл, правка — весь файл целиком.
// Файлы, которыми владеет канон, правило не смотрит — все dest, и verbatim (их текст целиком задаёт
// planFiles или удерживает исключение), и засеваемые (create-if-absent): второй write в тот же файл затёр
// бы первый. Среди dest сегодня нет файлов с копиями пинов — это закрепляет тест «в канон-файлах копий пинов нет».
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
		images: imageTargets(canon, params, exceptions),
	};
	// Образ, названный дважды, читается по первой записи — как uniqueByStart берёт первую копию.
	const images = new Map((params.images ?? []).toReversed().map((img) => [img.image, img]));
	const owned = new Set(canon.files.map((f) => f.dest));
	const drifts: Drift[] = [];
	for (const path of [...repo.files.keys()].sort()) {
		const kind = pinSiteKind(path);
		if (kind === undefined || owned.has(path)) continue;
		const text = repo.files.get(path) as string;
		const { text: content, changes } = rewritePinCopies(kind, text, pins, scan);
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
			change: { kind: 'write', file: path, content },
		});
	}
	return drifts;
}
