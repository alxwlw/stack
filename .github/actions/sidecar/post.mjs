// @ts-check
// Конец джобы, в том числе упавшей и отменённой: контейнер убирается по имени, которое main записал до `docker run`.
import { removeContainer } from './lib.mjs';

const name = process.env.STATE_name;
if (name) removeContainer(name);
