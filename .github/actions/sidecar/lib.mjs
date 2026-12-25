// @ts-check
// Разбор входов, сеть раннера и вызовы docker. Зависимостей нет: action идёт на раннере без установки.
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * @typedef {object} Inputs
 * @property {string} image
 * @property {number} port
 * @property {string[]} env
 * @property {string[]} options
 * @property {string[]} args
 * @property {string} healthCmd
 * @property {string} healthUrl
 * @property {number} timeout
 */

/**
 * Слова как в sh, но без подстановок: `$` остаётся собой.
 *
 * @param {string} input имя входа для текста отказа
 * @param {string} text
 * @returns {string[]}
 */
export function splitWords(input, text) {
	const unbalanced = () => new Error(`${input}: незакрытая кавычка или \\ в конце`);
	/** @type {string[]} */
	const words = [];
	let word = '';
	// Пустые кавычки — тоже слово, поэтому начало слова помнится отдельно от его текста.
	let started = false;
	let quote = '';
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (quote === "'") {
			if (c === "'") quote = '';
			else word += c;
		} else if (c === '\\') {
			i++;
			if (i === text.length) throw unbalanced();
			const next = text.charAt(i);
			if (next === '\n') continue;
			// В двойных кавычках sh снимает `\` только перед этими знаками.
			if (quote === '"' && !'"\\$`'.includes(next)) word += '\\';
			word += next;
			started = true;
		} else if (quote === '"') {
			if (c === '"') quote = '';
			else word += c;
		} else if (c === '"' || c === "'") {
			quote = c;
			started = true;
		} else if (' \t\r\n'.includes(c)) {
			if (started) words.push(word);
			word = '';
			started = false;
		} else {
			word += c;
			started = true;
		}
	}
	if (quote !== '') throw unbalanced();
	if (started) words.push(word);
	return words;
}

/**
 * Строки `ИМЯ=значение`; значение дословно.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parseEnv(text) {
	return text.split('\n').flatMap((raw, i) => {
		const line = raw.replace(/\r$/, '').trimStart();
		if (line === '') return [];
		// Самой строки в отказе нет: в ней может быть пароль.
		if (!/^[^=\s]+=/.test(line)) throw new Error(`env, строка ${i + 1}: нужно ИМЯ=значение`);
		return [line];
	});
}

/**
 * @param {string} text
 * @param {number} max
 */
const whole = (text, max) => {
	const n = Number(text);
	return /^\d+$/.test(text) && n >= 1 && n <= max ? n : undefined;
};

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {Inputs}
 */
export function readInputs(env) {
	/** @param {string} name */
	const raw = (name) => env[`INPUT_${name.toUpperCase()}`] ?? '';
	/** @param {string} name */
	const get = (name) => raw(name).trim();

	const image = get('image');
	if (image === '' || /\s/.test(image) || image.startsWith('-')) {
		throw new Error(`image: нужно имя образа, получено «${image}»`);
	}
	const port = whole(get('port'), 65_535);
	if (port === undefined) {
		throw new Error(`port: нужно целое число от 1 до 65535, получено «${get('port')}»`);
	}
	const timeout = whole(get('timeout'), Number.MAX_SAFE_INTEGER);
	if (timeout === undefined) {
		throw new Error(`timeout: нужно целое число секунд от 1, получено «${get('timeout')}»`);
	}
	const healthCmd = get('health-cmd');
	const healthUrl = get('health-url');
	if ((healthCmd === '') === (healthUrl === '')) {
		throw new Error('нужен ровно один вход из health-cmd и health-url');
	}
	if (healthUrl !== '' && !healthUrl.startsWith('/')) {
		throw new Error(`health-url: нужен путь, который начинается с /, получено «${healthUrl}»`);
	}
	const vars = parseEnv(raw('env'));
	const options = splitWords('options', raw('options'));
	// С этими флагами пропали бы имя, по которому идёт уборка, сеть раннера или лог упавшего контейнера.
	const own = options.map((w) => /^--(?:name|network|net|rm)(?==|$)/.exec(w)?.[0]).find(Boolean);
	if (own !== undefined) throw new Error(`options: ${own} задаёт сам action, уберите его`);
	const args = splitWords('args', raw('args'));
	return { image, port, env: vars, options, args, healthCmd, healthUrl, timeout };
}

/**
 * Id контейнера, в котором идёт процесс. Смотрится только точка /etc/hostname: на самой машине в mountinfo тоже есть
 * пути containers/<id>, но чужие.
 *
 * @param {string} mountinfo
 * @returns {string | undefined}
 */
export function containerId(mountinfo) {
	for (const line of mountinfo.split('\n')) {
		const [, , , root, point] = line.split(' ');
		if (point !== '/etc/hostname') continue;
		return /\/containers\/([0-9a-f]{64})\/hostname$/.exec(root ?? '')?.[1];
	}
	return undefined;
}

/**
 * Что спросить у docker о самом раннере: id из mountinfo, а без него — имя машины.
 *
 * @param {string} mountinfo
 * @param {string} hostname
 */
export function selfId(mountinfo, hostname) {
	return containerId(mountinfo) ?? hostname;
}

/**
 * Сеть, в которой sidecar виден раннеру по имени; undefined — раннер на машине.
 *
 * @param {Record<string, unknown>} networks
 * @returns {string | undefined}
 */
export function runnerNetwork(networks) {
	if (Object.hasOwn(networks, 'host')) return undefined;
	const own = Object.keys(networks).find((name) => name !== 'bridge');
	if (own === undefined) {
		throw new Error(
			'раннер стоит в сети bridge, имена контейнеров в ней не работают: дайте ему свою сеть',
		);
	}
	return own;
}

/**
 * Команда раннера с сообщением: без экранирования перевод строки обрывает его.
 *
 * @param {'error' | 'warning'} kind
 * @param {string} text
 */
export function annotation(kind, text) {
	const escaped = text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
	return `::${kind}::sidecar: ${escaped}`;
}

/**
 * @param {string[]} args
 * @param {{ timeout?: number, stdio?: import('node:child_process').StdioOptions }} [opts]
 */
export function docker(args, opts = {}) {
	return spawnSync('docker', args, {
		encoding: 'utf8',
		killSignal: 'SIGKILL',
		maxBuffer: 16 * 1024 * 1024,
		...opts,
	});
}

/**
 * Чем кончился вызов: код и конец вывода либо код ошибки запуска.
 *
 * @param {ReturnType<typeof docker>} run
 */
export function outcome(run) {
	const error = /** @type {NodeJS.ErrnoException | undefined} */ (run.error);
	if (run.status === null) return `код ошибки ${error?.code ?? run.signal}`;
	const output = `${run.stdout}${run.stderr}`.trim().slice(-500);
	return output === '' ? `код ${run.status}` : `код ${run.status}, вывод: ${output}`;
}

/**
 * `--volumes` — иначе анонимный том образа остаётся. Неудача не роняет джобу: уборка — не повод краснеть зелёной.
 *
 * @param {string} name
 * @param {number} [waitMs] сколько ждать контейнера, которого ещё нет: после отмены демон создаёт его с опозданием
 */
export async function removeContainer(name, waitMs = 0) {
	const deadline = Date.now() + waitMs;
	for (;;) {
		const run = docker(['rm', '--force', '--volumes', name], { timeout: 60_000 });
		// `rm --force` отсутствующего кончается кодом 0; удалённое имя он называет в stdout.
		if (run.status === 0 && run.stdout.trim() !== '') {
			console.log(`sidecar: контейнер ${name} удалён`);
			return;
		}
		const rest = deadline - Date.now();
		if (rest <= 0) {
			if (run.status !== 0) {
				console.log(
					annotation(
						'warning',
						`контейнер ${name} не удалён: ${outcome(run)}; найти: docker ps --all --filter label=stack.sidecar`,
					),
				);
			} else if (waitMs > 0) console.log(`sidecar: контейнер ${name} не появился`);
			else console.log(`sidecar: контейнера ${name} уже нет`);
			return;
		}
		await sleep(Math.min(1000, rest));
	}
}
