#!/usr/bin/env node
// Canon file — sync-managed: edits happen in alxwlw/stack, not here.
//
// Container healthcheck: `healthcheck.mjs <service-name>` asks Redis for the readiness key
// sg:service:healthy:<service-name>. Exit 0 — the key exists; 1 — it does not, or Redis could not
// be asked; 2 — no service name.
//
// A failure prints `healthcheck error: <reason>`, and the reason is a fixed text or an error code,
// never the text of an error. A refused SELECT is not a failure: it prints `healthcheck warning: …`.
// Nothing else comes out, whatever ioredis or the runtime has to say: they can quote the address, the
// user or the password, and Docker keeps this output in the health log of the container.
//
// Connection: REDIS_URL when it is set and not empty; otherwise REDIS_HOST (localhost),
// REDIS_PORT (6379), REDIS_USERNAME, REDIS_PASSWORD and REDIS_DB (0).
//
// REDIS_PASSWORD is sent only together with REDIS_USERNAME. A bare password is AUTH as the user
// `default`, and where that user is disabled the AUTH fails and takes the whole connection with it.
//
// It imports ioredis and nothing else of the repository: the image copies this one file.
//
// Contract: https://github.com/alxwlw/stack#readiness-key

import Redis from 'ioredis';

const [, , service] = process.argv;
if (!service) {
	console.error('usage: healthcheck.mjs <service-name>');
	process.exit(2);
}

function resolveRedisOptions() {
	if (process.env.REDIS_URL) {
		return process.env.REDIS_URL;
	}
	const username = process.env.REDIS_USERNAME || undefined;
	return {
		host: process.env.REDIS_HOST || 'localhost',
		port: Number(process.env.REDIS_PORT || '6379'),
		...(username ? { username, password: process.env.REDIS_PASSWORD || undefined } : {}),
		db: Number(process.env.REDIS_DB || '0'),
	};
}

// ioredis and the runtime write on their own, past the catch below (a warning, a DEBUG trace), and
// quote the address, the user and the password. So from here on only `say` writes.
const say = process.stderr.write.bind(process.stderr);
process.stderr.write = () => true;
// Bun writes console.warn past process.stderr, and Bun 1.3 a deprecation warning too.
console.warn = () => {};
process.noDeprecation = true;

const connOpts = resolveRedisOptions();

const commonOpts = {
	lazyConnect: true,
	connectTimeout: 2000,
	maxRetriesPerRequest: 1,
	enableOfflineQueue: false,
	// ioredis 6 sends CLIENT MAINT_NOTIFICATIONS on connect by default; Redis 7.4 refuses it.
	maintNotifications: 'disabled',
};

// Only the code of a system error or the first word of a Redis reply: a message is never printed.
function reasonOf(error) {
	if (typeof error?.code === 'string') return error.code;
	const reply = error?.name === 'ReplyError' ? /^[A-Z]+\b/.exec(error.message) : null;
	return reply ? reply[0] : 'connection failed';
}

let redis;
let firstError;
try {
	redis =
		typeof connOpts === 'string'
			? new Redis(connOpts, commonOpts)
			: new Redis({ ...commonOpts, ...connOpts });
	// `connect()` mostly rejects with "Connection is closed.": the cause is in the first event.
	redis.on('error', (err) => {
		firstError ??= err;
	});
	await redis.connect();
	// Redis refused SELECT: ioredis connects all the same and goes on with database 0.
	if (firstError?.command?.name === 'select') {
		say(`healthcheck warning: SELECT refused (${reasonOf(firstError)}), database 0 was asked\n`);
		firstError = undefined;
	}
	const exists = await redis.exists(`sg:service:healthy:${service}`);
	process.exit(exists === 1 ? 0 : 1);
} catch (err) {
	// No client yet: the constructor refused REDIS_URL.
	const badUrl = !redis && typeof connOpts === 'string';
	const reason = badUrl ? 'REDIS_URL is not a valid URL' : reasonOf(firstError ?? err);
	say(`healthcheck error: ${reason}\n`);
	process.exit(1);
} finally {
	redis?.disconnect();
}
