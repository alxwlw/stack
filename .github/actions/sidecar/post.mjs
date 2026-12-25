// @ts-check
// Конец джобы, в том числе упавшей и отменённой: контейнер убирается по имени, которое main записал до `docker run`.
import { removeContainer } from './lib.mjs';

const name = process.env.STATE_name;
// После отмены во время `docker run` контейнер может ещё только создаваться.
if (name) await removeContainer(name, process.env.STATE_cancelled ? 10_000 : 0);
